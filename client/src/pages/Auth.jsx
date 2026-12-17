import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { homeFor, useAuth } from '../auth.jsx';
import { ErrorNote, Field, Loading, useSubmit } from '../components/ui.jsx';
import { CodeInput, RecoveryCodes, TwoStepSetup } from '../components/TwoStep.jsx';

function AuthCard({ title, subtitle, children }) {
  return (
    <div className="auth">
      <div className="auth-card">
        <div className="brand-line">⌂ Leadway Estate</div>
        <h1>{title}</h1>
        {subtitle && <p className="muted" style={{ marginTop: 4 }}>{subtitle}</p>}
        {children}
      </div>
    </div>
  );
}

export function Login() {
  const { user, setUser, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [step, setStep] = useState('password'); // password | verify | setup | codes
  const [code, setCode] = useState('');
  const [held, setHeld] = useState(null); // signed-in user + recovery codes, shown before going on
  const go = (u) => navigate(u.mustChangePassword ? '/change-password' : location.state?.from || homeFor(u), { replace: true });
  const { busy, error, run, setError } = useSubmit(async () => {
    const out = await login(email, password);
    if (out.mfa) {
      setStep(out.mfa);
      setCode('');
    } else go(out.user);
  });
  const verify = useSubmit(async () => {
    const { user: u } = await api.post('/api/auth/login/mfa', { code });
    setUser(u);
    go(u);
  });
  const restart = () => {
    setStep('password');
    setPassword('');
    setError(null);
  };
  if (user === undefined) return <Loading />;
  if (user && !user.mustChangePassword && !held) return <Navigate to={homeFor(user)} replace />;

  if (step === 'verify') {
    return (
      <AuthCard title="Two-step sign-in" subtitle="Enter the 6-digit code from your authenticator app.">
        <form onSubmit={verify.run} style={{ marginTop: 18 }}>
          <ErrorNote error={verify.error} />
          <Field label="Code" hint="Lost your phone? Enter one of your recovery codes instead.">
            <CodeInput value={code} onChange={setCode} allowRecovery />
          </Field>
          <button className="btn btn-block" disabled={verify.busy || code.length < 6}>
            {verify.busy ? 'Checking…' : 'Sign in'}
          </button>
          <p style={{ textAlign: 'center', marginBottom: 0 }}>
            <button type="button" className="btn btn-ghost btn-small" onClick={restart}>Start again</button>
          </p>
        </form>
      </AuthCard>
    );
  }
  if (step === 'setup') {
    return (
      <AuthCard title="Set up two-step sign-in" subtitle="Administrators must confirm each sign-in with a code from their phone. This takes about a minute.">
        <div style={{ marginTop: 18 }}>
          <TwoStepSetup
            setupUrl="/api/auth/login/mfa/setup"
            confirmUrl="/api/auth/login/mfa/confirm"
            onDone={(out) => {
              setHeld(out);
              setUser(out.user);
              setStep('codes');
            }}
          />
          <p style={{ textAlign: 'center', marginBottom: 0 }}>
            <button type="button" className="btn btn-ghost btn-small" onClick={restart}>Cancel</button>
          </p>
        </div>
      </AuthCard>
    );
  }
  if (step === 'codes' && held) {
    return (
      <AuthCard title="Your recovery codes" subtitle="Two-step sign-in is on.">
        <div style={{ marginTop: 18 }}>
          <RecoveryCodes codes={held.recoveryCodes} onDone={() => go(held.user)} doneLabel="I've saved these codes, continue" />
        </div>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Sign in" subtitle="Residents' portal and executive dashboard">
      <form onSubmit={run} style={{ marginTop: 18 }}>
        <ErrorNote error={error} />
        <Field label="Email">
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <Field label="Password">
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <button className="btn btn-block" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <p style={{ textAlign: 'center', marginBottom: 0 }}>
          <Link to="/forgot-password">Forgot your password?</Link>
        </p>
      </form>
    </AuthCard>
  );
}

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(null);
  const { busy, error, run } = useSubmit(async () => setDone((await api.post('/api/auth/forgot-password', { email })).message));
  return (
    <AuthCard title="Reset your password" subtitle="We'll email you a link to choose a new one.">
      {done ? (
        <div className="alert alert-good" style={{ marginTop: 18 }}>
          {done}
        </div>
      ) : (
        <form onSubmit={run} style={{ marginTop: 18 }}>
          <ErrorNote error={error} />
          <Field label="Email">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </Field>
          <button className="btn btn-block" disabled={busy}>
            {busy ? 'Sending…' : 'Email me a reset link'}
          </button>
        </form>
      )}
      <p style={{ textAlign: 'center', marginBottom: 0 }}>
        <Link to="/login">Back to sign in</Link>
      </p>
    </AuthCard>
  );
}

export const PASSWORD_HINT = 'At least 12 characters. A few unrelated words together make a strong, memorable password, e.g. "mango river lantern 7".';

export function ResetPassword() {
  const [params] = useSearchParams();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [done, setDone] = useState(false);
  const welcome = params.get('welcome') === '1';
  const { busy, error, run, setError } = useSubmit(async () => {
    if (pw !== pw2) return setError(new Error('The two passwords do not match'));
    await api.post('/api/auth/reset-password', { token: params.get('token') || '', newPassword: pw });
    setDone(true);
  });
  return (
    <AuthCard
      title={welcome ? 'Welcome: choose your password' : 'Choose a new password'}
      subtitle={welcome ? 'Your account is ready. Choose a password to sign in with. This link works once.' : undefined}
    >
      {done ? (
        <>
          <div className="alert alert-good" style={{ marginTop: 18 }}>
            {welcome ? 'Your password is set.' : 'Your password has been changed.'} You can now sign in.
          </div>
          <Link className="btn btn-block" to="/login">
            Sign in
          </Link>
        </>
      ) : (
        <form onSubmit={run} style={{ marginTop: 18 }}>
          <ErrorNote error={error} />
          <Field label="New password" hint={PASSWORD_HINT}>
            <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
          </Field>
          <Field label="Repeat new password">
            <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required />
          </Field>
          <button className="btn btn-block" disabled={busy}>
            Save password
          </button>
        </form>
      )}
    </AuthCard>
  );
}

export function ChangePasswordForm({ onDone, compact }) {
  const { setUser } = useAuth();
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const { busy, error, run, setError } = useSubmit(async () => {
    if (pw !== pw2) return setError(new Error('The two new passwords do not match'));
    const { user } = await api.post('/api/auth/change-password', { currentPassword: current, newPassword: pw });
    setUser(user);
    setCurrent('');
    setPw('');
    setPw2('');
    onDone?.(user);
  });
  return (
    <form onSubmit={run} style={{ marginTop: compact ? 0 : 18 }}>
      <ErrorNote error={error} />
      <Field label="Current password">
        <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      </Field>
      <Field label="New password" hint={PASSWORD_HINT}>
        <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
      </Field>
      <Field label="Repeat new password">
        <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required />
      </Field>
      <button className={`btn ${compact ? '' : 'btn-block'}`} disabled={busy}>
        {busy ? 'Saving…' : 'Change password'}
      </button>
    </form>
  );
}

export function ChangePassword() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (user === undefined) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  return (
    <AuthCard title="Choose your password" subtitle={`Welcome, ${user.firstName}. Please choose your own password before continuing.`}>
      <ChangePasswordForm onDone={(u) => navigate(homeFor(u), { replace: true })} />
      <p style={{ textAlign: 'center', marginBottom: 0 }}>
        <button className="btn btn-ghost btn-small" onClick={logout}>
          Sign out
        </button>
      </p>
    </AuthCard>
  );
}
