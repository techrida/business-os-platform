'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';

const EditorGuard = createContext({
  editorBlocked: false,
  setEditorBlocked: (_blocked: boolean) => {},
  actionPending: false,
  setActionPending: (_pending: boolean) => {},
});

/** The clauses and the lifecycle buttons are separate panels of the same record. */
export function ContractEditorGuard({ children }: { children: ReactNode }) {
  const [editorBlocked, setEditorBlocked] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  return (
    <EditorGuard value={{ editorBlocked, setEditorBlocked, actionPending, setActionPending }}>
      {children}
    </EditorGuard>
  );
}

export const useContractEditorGuard = () => useContext(EditorGuard);
