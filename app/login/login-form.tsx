'use client';

import { useRef, useState, type FormEvent } from 'react';

export function LoginForm() {
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current) return;
    locked.current = true;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError('');

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: fields.get('username'), password: fields.get('password') }),
      });
      if (response.ok) {
        const { role } = await response.json();
        if (role === 'AGRICULTEUR' || role === 'RESPONSABLE') {
          window.location.replace(role === 'AGRICULTEUR' ? '/signalement' : '/decision-room');
          return;
        }
      }
      setError(response.status === 401 || response.status === 400
        ? 'Identifiant ou mot de passe incorrect.'
        : response.status === 429 ? 'Trop de tentatives. Réessayez plus tard.' : 'Connexion indisponible. Réessayez.');
    } catch {
      setError('Connexion indisponible. Réessayez.');
    }
    locked.current = false;
    setPending(false);
  }

  return <form className="login-form" method="post" action="/api/auth/login" aria-busy={pending} onSubmit={login}>
    <div className="login-field">
      <label htmlFor="login-username">Identifiant</label>
      <input id="login-username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={64} />
    </div>
    <div className="login-field">
      <label htmlFor="login-password">Mot de passe</label>
      <input id="login-password" name="password" type="password" autoComplete="current-password" required maxLength={256} />
    </div>
    {error && <p className="login-error" role="alert">{error}</p>}
    <button type="submit" disabled={pending}>{pending ? 'Connexion…' : 'Se connecter'}</button>
  </form>;
}
