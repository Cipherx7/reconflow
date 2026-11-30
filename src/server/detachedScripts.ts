import path from 'node:path';
import { buildPathPrefix } from '../shared/onboardingLogic';
import { posixQuote } from '../shared/safeCommand';

export interface DetachedRunnerScriptOptions {
  safeRun: string;
  safeNode: string;
  safeLine: string;
  extraEnvLines?: string[];
  baseDirExpr?: string;
}

export interface DetachedLaunchCommandOptions {
  safeRun: string;
  safeNode: string;
  stdinB64: string;
  runnerB64: string;
  baseDirExpr?: string;
}

export interface DetachedTailCommandOptions {
  remoteLogPath: string;
  remoteDonePath: string;
  remotePid: number;
  startLine: number;
}

export interface ParsedSentinelLine {
  kind: 'stdout' | 'exit' | 'missing' | 'lost' | 'err';
  prefixStdout?: string;
  exitCode?: number;
  errMessage?: string;
}

/**
 * Builds the self-contained POSIX sh script written to `$DIR/run.sh` on the target server.
 *
 * Key guarantees:
 * 1. Defines `DIR`, `LOG_FILE`, `DONE_FILE`, `STDIN_FILE`, and `PID_FILE` explicitly inside
 *    the script (never relies on unexported parent shell variables).
 * 2. Writes its own real PID (`$$`) atomically to `run.pid` before executing the tool so
 *    even when `setsid` forks on Linux, the monitor tracks the true runner PID/PGID.
 * 3. Installs POSIX traps on EXIT/TERM/INT/HUP to atomically write `exit.done` (`mv -f`),
 *    preventing false "vanished without exit marker" errors.
 */
export function buildDetachedRunnerScript(opts: DetachedRunnerScriptOptions): string {
  const baseDir = opts.baseDirExpr ?? '$HOME/reconflow/runs';
  const dirExpr = `"${baseDir}/${opts.safeRun}/${opts.safeNode}"`;
  const extraEnv = opts.extraEnvLines ?? [];

  return [
    '#!/usr/bin/env sh',
    buildPathPrefix(),
    `DIR=${dirExpr}`,
    'LOG_FILE="$DIR/output.log"',
    'DONE_FILE="$DIR/exit.done"',
    'STDIN_FILE="$DIR/stdin.txt"',
    'PID_FILE="$DIR/run.pid"',
    'mkdir -p "$DIR" || exit 1',
    'printf \'%s\\n\' "$$" > "$PID_FILE.tmp" && mv -f "$PID_FILE.tmp" "$PID_FILE"',
    'FINAL_RC=1',
    'write_done() {',
    '  if [ ! -f "$DONE_FILE" ]; then',
    '    printf \'%s\\n\' "$FINAL_RC" > "$DONE_FILE.tmp" && mv -f "$DONE_FILE.tmp" "$DONE_FILE"',
    '  fi',
    '}',
    "trap 'FINAL_RC=143; write_done; exit 143' TERM INT HUP",
    "trap 'write_done' EXIT",
    ...extraEnv,
    'cd "$DIR" || { FINAL_RC=1; exit 1; }',
    `${opts.safeLine} < "$STDIN_FILE" > "$LOG_FILE" 2>&1`,
    'FINAL_RC=$?',
    'write_done',
    'exit "$FINAL_RC"',
    '',
  ].join('\n');
}

/**
 * Builds the POSIX sh launch command executed over SSH to stage `stdin.txt` + `run.sh`,
 * start `run.sh` in its own detached session (`setsid` or `nohup`), wait briefly for `run.pid`
 * (or `exit.done` on fast-finishing tools), and emit `PID:`, `LOG:`, and `DONE:` lines.
 */
export function buildDetachedLaunchCommand(opts: DetachedLaunchCommandOptions): string {
  const baseDir = opts.baseDirExpr ?? '$HOME/reconflow/runs';
  const dirExpr = `"${baseDir}/${opts.safeRun}/${opts.safeNode}"`;
  const stdinStage =
    opts.stdinB64.length > 0
      ? `printf '%s' ${posixQuote(opts.stdinB64)} | (base64 -d 2>/dev/null || base64 -D) > "$DIR/stdin.txt";`
      : ': > "$DIR/stdin.txt";';

  return [
    buildPathPrefix(),
    `DIR=${dirExpr};`,
    'mkdir -p "$DIR" || exit 1;',
    stdinStage,
    `printf '%s' ${posixQuote(opts.runnerB64)} | (base64 -d 2>/dev/null || base64 -D) > "$DIR/run.sh";`,
    'chmod 700 "$DIR/run.sh";',
    ': > "$DIR/output.log";',
    ': > "$DIR/launch.err";',
    'rm -f "$DIR/exit.done" "$DIR/exit.done.tmp" "$DIR/run.pid" "$DIR/run.pid.tmp";',
    'if command -v setsid >/dev/null 2>&1; then setsid sh "$DIR/run.sh" </dev/null >"$DIR/launch.err" 2>&1 & else nohup sh "$DIR/run.sh" </dev/null >"$DIR/launch.err" 2>&1 & fi;',
    'LAUNCH_PID=$!;',
    'i=0;',
    'while [ "$i" -lt 30 ] && [ ! -s "$DIR/run.pid" ] && [ ! -f "$DIR/exit.done" ]; do sleep 0.1; i=$((i + 1)); done;',
    'REAL_PID=$(cat "$DIR/run.pid" 2>/dev/null || echo "$LAUNCH_PID");',
    'echo "PID:$REAL_PID";',
    'echo "LOG:$DIR/output.log";',
    'echo "DONE:$DIR/exit.done"',
  ].join(' ');
}

/**
 * Builds the POSIX sh monitor/tail command used by `reattachDetachedCommand`.
 *
 * Key guarantees:
 * 1. If `exit.done` already exists (fast-finishing tool), dumps the log synchronously via
 *    `tail -n +<startLine>` with zero `tail -f` background-kill race.
 * 2. Otherwise tails live until `exit.done` appears, waits briefly for buffered lines to flush,
 *    and stops `tail` cleanly.
 * 3. If the process genuinely disappears without `exit.done` (e.g. SIGKILL / OOM), emits any
 *    captured `launch.err` diagnostics via `__RF_ERR__:` before `__RF_LOST__`.
 */
export function buildDetachedTailCommand(opts: DetachedTailCommandOptions): string {
  const logQ = posixQuote(opts.remoteLogPath);
  const doneQ = posixQuote(opts.remoteDonePath);
  const errPath = path.posix.join(path.posix.dirname(opts.remoteLogPath), 'launch.err');
  const errQ = posixQuote(errPath);
  const pid = Math.floor(opts.remotePid);
  const startLine = Math.max(1, Math.floor(opts.startLine));

  return [
    `if [ ! -f ${logQ} ] && [ ! -f ${doneQ} ]; then echo "__RF_MISSING__"; exit 2; fi;`,
    `if [ -f ${doneQ} ]; then tail -n +${startLine} ${logQ} 2>/dev/null; RC=$(cat ${doneQ} 2>/dev/null || echo 1); echo "__RF_EXIT__:$RC"; exit 0; fi;`,
    `tail -n +${startLine} -f ${logQ} 2>/dev/null &`,
    'TAIL_PID=$!;',
    `while [ ! -f ${doneQ} ]; do`,
    `  if ! kill -0 ${pid} 2>/dev/null; then`,
    '    sleep 0.5;',
    `    if [ ! -f ${doneQ} ]; then`,
    '      kill $TAIL_PID 2>/dev/null;',
    '      wait $TAIL_PID 2>/dev/null;',
    `      if [ -s ${errQ} ]; then while IFS= read -r _rf_err; do echo "__RF_ERR__:$_rf_err"; done < ${errQ}; fi;`,
    '      echo "__RF_LOST__";',
    '      exit 3;',
    '    fi;',
    '    break;',
    '  fi;',
    '  sleep 0.5;',
    'done;',
    'sleep 0.35;',
    'kill $TAIL_PID 2>/dev/null;',
    'wait $TAIL_PID 2>/dev/null;',
    `RC=$(cat ${doneQ} 2>/dev/null || echo 1);`,
    'echo "__RF_EXIT__:$RC"',
  ].join(' ');
}

/**
 * Parses a line emitted by `buildDetachedTailCommand`, tolerating tools whose final stdout line
 * did not end with a trailing newline before the sentinel marker was appended.
 */
export function parseDetachedTailLine(line: string): ParsedSentinelLine {
  const exitIdx = line.lastIndexOf('__RF_EXIT__:');
  if (exitIdx !== -1) {
    const rawCode = line.slice(exitIdx + '__RF_EXIT__:'.length).trim();
    const parsedCode = Number(rawCode);
    return {
      kind: 'exit',
      prefixStdout: exitIdx > 0 ? line.slice(0, exitIdx) : undefined,
      exitCode: Number.isFinite(parsedCode) ? parsedCode : 1,
    };
  }
  const missingIdx = line.lastIndexOf('__RF_MISSING__');
  if (missingIdx !== -1) {
    return {
      kind: 'missing',
      prefixStdout: missingIdx > 0 ? line.slice(0, missingIdx) : undefined,
    };
  }
  const lostIdx = line.lastIndexOf('__RF_LOST__');
  if (lostIdx !== -1) {
    return {
      kind: 'lost',
      prefixStdout: lostIdx > 0 ? line.slice(0, lostIdx) : undefined,
    };
  }
  const errIdx = line.lastIndexOf('__RF_ERR__:');
  if (errIdx !== -1) {
    return {
      kind: 'err',
      prefixStdout: errIdx > 0 ? line.slice(0, errIdx) : undefined,
      errMessage: line.slice(errIdx + '__RF_ERR__:'.length).trim(),
    };
  }
  return { kind: 'stdout' };
}
