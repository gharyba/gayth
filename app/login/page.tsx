import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { roleHome } from '../../src/server/auth.ts';
import { currentPageRole } from '../../src/server/page-session.ts';
import { LoginForm } from './login-form.tsx';
import './login.css';

export const runtime = 'nodejs';
export const metadata: Metadata = {
  title: 'Connexion | GHAYTH',
  icons: { icon: '/ghayth/ghayth-favicon.svg' },
};

export default async function LoginPage() {
  const role = await currentPageRole();
  if (role) redirect(roleHome(role));

  return <main className="login-page">
    <div className="login-shell">
      <div className="login-brand">
        <div>
          {/* The approved bilingual vector is served locally. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/ghayth/ghayth-lockup-dark.svg" alt="GHAYTH | غيث" width="220" height="48" />
          <p className="login-slogan" lang="ar-TN" dir="rtl">نعرفوا وين نبدأوا</p>
        </div>
        <dl className="login-roles">
          <div><dt>Agriculteur</dt><dd>Envoyer une observation</dd></div>
          <div><dt>Responsable</dt><dd>Planifier les visites</dd></div>
        </dl>
      </div>
      <section className="login-content" aria-labelledby="login-title">
        <h1 id="login-title">Connexion</h1>
        <p>Utilisez le compte de démonstration de votre rôle.</p>
        <LoginForm />
      </section>
    </div>
  </main>;
}
