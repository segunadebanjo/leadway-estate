import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Card, ErrorNote, Field, Loading, PageHeader, useFetch, useSubmit } from '../components/ui.jsx';
import { CodeInput, RecoveryCodes, TwoStepSetup } from '../components/TwoStep.jsx';
import { ChangePasswordForm } from './Auth.jsx';
import { humanize, plot } from '../format.js';

export default function Account() {
  const { user, refresh } = useAuth();
  const [phone, setPhone] = useState(user.phone || '');
  const [saved, setSaved] = useState(false);
  const [pwDone, setPwDone] = useState(false);
  const { busy, error, run } = useSubmit(async () => {
    await api.patch('/api/me/profile', { phone: phone || null });
    await refresh();
    setSaved(true);
  });
  return (
    <>
      <PageHeader title="My account" />
      <div className="grid grid-2">
        <Card title="Details">
          <dl className="kv">
            <dt>Name</dt><dd>{user.firstName} {user.lastName}</dd>
            <dt>Membership ID</dt><dd><strong>{user.membershipId}</strong></dd>
            <dt>Email</dt><dd>{user.email}</dd>
            <dt>Role</dt><dd>{humanize(user.role)}</dd>
            {['RESIDENT', 'LANDLORD'].includes(user.role) && (<><dt>Occupancy</dt><dd>{humanize(user.occupancyType)}</dd><dt>Address</dt><dd>{[user.plotNumber && plot(user.plotNumber), user.street].filter(Boolean).join(', ') || '—'}</dd></>)}
          </dl>
          <form onSubmit={run} style={{ marginTop: 18 }}>
            <ErrorNote error={error} />
            {saved && <div className="alert alert-good">Phone number saved.</div>}
            <Field label="Phone (for SMS notices)" hint="Nigerian mobile number, e.g. 0803 123 4567">
              <input value={phone} onChange={(e) => { setPhone(e.target.value); setSaved(false); }} />
            </Field>
            <button className="btn" disabled={busy}>Save</button>
          </form>
          <p className="muted" style={{ fontSize: '.85rem' }}>To change your name, email or address, contact the estate office.</p>
        </Card>
        <Card title="Change password">
          {pwDone && <div className="alert alert-good">Password changed. Other devices have been signed out.</div>}
          <ChangePasswordForm compact onDone={() => setPwDone(true)} />
        </Card>
        <TwoStepCard />
      </div>
    </>
  );
}

function TwoStepCard() {
  const { data, error, reload } = useFetch('/api/auth/mfa');
  const [mode, setMode] = useState(null); // setup | codes | renew | off
  const [codes, setCodes] = useState(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const renew = useSubmit(async () => {
    setCodes((await api.post('/api/auth/mfa/recovery-codes', { code })).recoveryCodes);
    setCode('');
    setMode('codes');
    reload();
  });
  const off = useSubmit(async () => {
    await api.post('/api/auth/mfa/disable', { password });
    setPassword('');
    setMode(null);
    reload();
  });
  const close = () => { setMode(null); setCodes(null); reload(); };
  return (
    <Card title="Two-step sign-in">
      {error ? <ErrorNote error={error} onRetry={reload} /> : !data ? <Loading /> : mode === 'setup' ? (
        <TwoStepSetup setupUrl="/api/auth/mfa/setup" confirmUrl="/api/auth/mfa/confirm" onDone={(out) => { setCodes(out.recoveryCodes); setMode('codes'); }} />
      ) : mode === 'codes' && codes ? (
        <RecoveryCodes codes={codes} onDone={close} doneLabel="Done" />
      ) : (
        <>
          <p style={{ marginTop: 0 }}>
            {data.enabled
              ? <>On since {new Date(data.enabledAt).toLocaleDateString('en-GB', { dateStyle: 'medium' })}. Signing in asks for a code from your authenticator app. <strong>{data.recoveryCodesLeft}</strong> recovery code{data.recoveryCodesLeft === 1 ? '' : 's'} left.</>
              : 'Off. Turn it on so that signing in also needs a code from your phone: someone who learns your password still cannot get in.'}
          </p>
          {data.required && <p className="muted" style={{ fontSize: '.85rem' }}>Required for administrators.</p>}
          {!data.enabled && <button className="btn" onClick={() => setMode('setup')}>Turn on</button>}
          {data.enabled && mode !== 'renew' && mode !== 'off' && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-ghost" onClick={() => setMode('renew')}>New recovery codes</button>
              {!data.required && <button className="btn btn-ghost" onClick={() => setMode('off')}>Turn off</button>}
            </div>
          )}
          {mode === 'renew' && (
            <form onSubmit={renew.run}>
              <ErrorNote error={renew.error} />
              <Field label="Code from your authenticator app" hint="Your old recovery codes stop working.">
                <CodeInput value={code} onChange={setCode} />
              </Field>
              <button className="btn" disabled={renew.busy || code.length !== 6}>Make new codes</button>{' '}
              <button type="button" className="btn btn-ghost" onClick={() => setMode(null)}>Cancel</button>
            </form>
          )}
          {mode === 'off' && (
            <form onSubmit={off.run}>
              <ErrorNote error={off.error} />
              <Field label="Your password">
                <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
              </Field>
              <button className="btn btn-danger" disabled={off.busy}>Turn off</button>{' '}
              <button type="button" className="btn btn-ghost" onClick={() => setMode(null)}>Cancel</button>
            </form>
          )}
        </>
      )}
    </Card>
  );
}
