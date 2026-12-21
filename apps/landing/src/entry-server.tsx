// SPDX-License-Identifier: AGPL-3.0-only
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { App } from './App';

export function render(pathname = '/'): string {
  return renderToString(
    <StrictMode>
      <App initialPath={pathname} />
    </StrictMode>,
  );
}
