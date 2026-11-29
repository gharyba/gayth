'use client';

import { useRef, useState } from 'react';

export function SessionExit({ label = 'Se déconnecter', className }: { label?: string; className?: string }) {
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function exit() {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      if (!response.ok && response.status !== 401) throw new Error('logout_failed');
      window.location.replace('/login');
    } catch {
      setFailed(true);
      setPending(false);
      locked.current = false;
    }
  }

  return <>
    <button type="button" className={className} disabled={pending} onClick={() => void exit()}>{pending ? 'Déconnexion…' : label}</button>
    {failed && <p role="alert">La déconnexion a échoué. Réessayez.</p>}
  </>;
}
