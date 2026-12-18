import type { ReactNode } from 'react';
import { AgentGeneratorMark } from '@/components/icons/Logo';
import './access.css';

/** The frame around sign-in: brand, one card, project footer. */
export function AccessLayout({ children }: { children: ReactNode }) {
  return <main className="ag-access">
    <header className="ag-access-brand"><AgentGeneratorMark size={36} /><span>Agent Generator</span></header>
    <section className="ag-access-card">{children}</section>
    <footer className="ag-access-footer">Build AI agents. Own your code. Run anywhere.<br />
      <a href="https://github.com/ruslanmv/agent-generator" target="_blank" rel="noopener noreferrer">Open source on GitHub ↗</a>
    </footer>
  </main>;
}
