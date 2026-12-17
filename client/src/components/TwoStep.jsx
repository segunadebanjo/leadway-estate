import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ErrorNote, Field, Loading, useSubmit } from './ui.jsx';

/** The 6-digit code box, phone-friendly (numeric keypad, one-time-code autofill). */
export function CodeInput({ value, onChange, allowRecovery, autoFocus = true }) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(allowRecovery ? e.target.value.slice(0, 20) : e.target.value.replace(/\D/g, '').slice(0, 6))}
      inputMode={allowRecovery ? 'text' : 'numeric'}
      autoComplete="one-time-code"
      placeholder={allowRecovery ? '123456 or XXXX-XXXX' : '123456'}
      required
      autoFocus={autoFocus}
      style={{ fontSize: '1.3rem', letterSpacing: allowRecovery ? '.05em' : '.3em', textAlign: 'center' }}
    />
  );
}

/**
 * Set up an authenticator app: shows the QR code (and the key to type in), then asks
 * for the first code. `setupUrl` / `confirmUrl` are the sign-in or the Account routes.
 * onDone gets the server's reply ({ recoveryCodes, user? }).
 */
export function TwoStepSetup({ setupUrl, confirmUrl, onDone }) {
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [code, setCode] = useState('');
  useEffect(() => {
    api.post(setupUrl).then(setInfo, setLoadError);
  }, [setupUrl]);
  const { busy, error, run } = useSubmit(async () => onDone(await api.post(confirmUrl, { code })));
  if (loadError) return <ErrorNote error={loadError} />;
  if (!info) return <Loading what="Preparing" />;
  return (
    <form onSubmit={run}>
      <ol className="steps-list" style={{ paddingLeft: 18, lineHeight: 1.5 }}>
        <li>
          Install an authenticator app on your phone, such as <strong>Google Authenticator</strong>, <strong>Microsoft Authenticator</strong> or <strong>Authy</strong>.
        </li>
        <li>In the app, add an account and scan this code:</li>
      </ol>
      <div style={{ textAlign: 'center', margin: '8px 0 4px' }}>
        <img src={info.qr} alt="QR code to scan with your authenticator app" width="200" height="200" style={{ background: '#fff', padding: 6, borderRadius: 8 }} />
      </div>
      <details style={{ marginBottom: 12, fontSize: '.9rem' }}>
        <summary>Can't scan it? Type this key instead</summary>
        <code style={{ display: 'block', marginTop: 6, wordBreak: 'break-all', fontSize: '1rem' }}>{info.secret.match(/.{1,4}/g).join(' ')}</code>
      </details>
      <ol start="3" style={{ paddingLeft: 18, marginTop: 0 }}>
        <li>Enter the 6-digit code the app now shows.</li>
      </ol>
      <ErrorNote error={error} />
      <Field label="Code from the app">
        <CodeInput value={code} onChange={setCode} />
      </Field>
      <button className="btn btn-block" disabled={busy || code.length !== 6}>
        {busy ? 'Checking…' : 'Turn on two-step sign-in'}
      </button>
    </form>
  );
}

/** Shows recovery codes once, with copy and download, and a "saved them" button. */
export function RecoveryCodes({ codes, onDone, doneLabel = "I've saved these codes" }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([`Leadway Estate recovery codes\nEach code works once, if you can't use your authenticator app.\n\n${text}\n`], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'leadway-estate-recovery-codes.txt' });
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div>
      <div className="alert alert-warn">
        Keep these somewhere safe, away from your phone (for example printed, or in a password manager). If you lose your phone, each code lets you sign in once. They are shown only now.
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6, fontFamily: 'ui-monospace, monospace', fontSize: '1.05rem', margin: '12px 0', textAlign: 'center' }}>
        {codes.map((c) => <span key={c}>{c}</span>)}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => navigator.clipboard?.writeText(text).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button>
        <button type="button" className="btn btn-ghost btn-small" onClick={download}>Download</button>
      </div>
      {onDone && <button type="button" className="btn btn-block" onClick={onDone}>{doneLabel}</button>}
    </div>
  );
}
