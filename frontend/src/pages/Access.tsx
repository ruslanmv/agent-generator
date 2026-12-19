import type { ReactNode } from 'react';
import { AgentGeneratorMark } from '@/components/icons/Logo';
import './access.css';

/**
 * The frame around sign-in: one centred column with the mark, the product name and one
 * line of copy, then the ways in. No card on phones; a quiet boundary on wider screens.
 */
export function AccessLayout({ children }: { children: ReactNode }) {
  return (
    <main className="ag-access">
      <div className="ag-access-panel">
        <header className="ag-access-head">
          <span className="ag-access-mark" aria-hidden="true">
            <AgentGeneratorMark size={44} />
          </span>
          <h1>Agent Generator</h1>
          <p className="ag-access-lead">Build AI agents. Own your code. Run anywhere.</p>
        </header>
        {children}
      </div>
      <footer className="ag-access-footer">
        <a href="https://github.com/ruslanmv/agent-generator" target="_blank" rel="noopener noreferrer">
          Open source on GitHub <span aria-hidden="true">↗</span>
          <span className="ag-sr-only"> (opens in a new tab)</span>
        </a>
      </footer>
    </main>
  );
}
