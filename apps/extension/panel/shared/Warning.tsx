import type { ReactNode } from 'react';
import { WarningIcon } from './icons';

export function Warning({ children }: { readonly children: ReactNode }) {
  return (
    <div className="warning-box">
      <WarningIcon />
      {children}
    </div>
  );
}
