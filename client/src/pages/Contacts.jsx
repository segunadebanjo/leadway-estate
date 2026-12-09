import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Icon } from '../components/icons.jsx';
import { Badge, Card, Drawer, Empty, ErrorNote, Field, Listing, PageHeader, SubmitButton, fieldErrors, useFetch, useSubmit } from '../components/ui.jsx';

export default function Contacts() {
  const { user } = useAuth();
  const admin = user.role === 'ADMIN';
  const list = useFetch(`/api/security/contacts${admin ? '?all=1' : ''}`);
  const [edit, setEdit] = useState(null);
  return (
    <>
      <PageHeader
        title="Emergency contacts"
        subtitle="Tap a number to call"
        actions={admin && <button className="btn" onClick={() => setEdit({})}><Icon name="plus" size={17} /> Add contact</button>}
      />
      <Listing state={list} cols={2} rows={4}>
        {(d) =>
          !d.rows.length ? (
            <Empty icon="phone" title="No contacts yet" action={admin && <button className="btn" onClick={() => setEdit({})}>Add the first one</button>}>
              {admin ? 'Add the gate, police, fire service and ambulance so residents have them to hand.' : 'The estate office has not added any yet.'}
            </Empty>
          ) : (
            <div className="grid grid-3">
              {d.rows.map((c) => (
                <Card key={c.id} className={c.isActive ? '' : 'muted'}>
                  <div className="actions" style={{ justifyContent: 'space-between' }}>
                    <span className="chip">{c.category}</span>
                    {admin && (
                      <span className="actions">
                        {!c.isActive && <Badge status="INACTIVE" />}
                        <button className="btn btn-ghost btn-small" onClick={() => setEdit(c)}>Edit</button>
                      </span>
                    )}
                  </div>
                  <h2 style={{ margin: '10px 0 6px' }}>{c.name}</h2>
                  <a className="btn" href={`tel:${c.phone.replace(/\s/g, '')}`}>
                    <Icon name="phone" size={16} /> <span className="num">{c.phone}</span>
                  </a>
                  {c.altPhone && (
                    <div style={{ marginTop: 6 }}>
                      <a href={`tel:${c.altPhone.replace(/\s/g, '')}`} className="num">{c.altPhone}</a>
                    </div>
                  )}
                  {c.notes && <p className="muted small" style={{ marginBottom: 0 }}>{c.notes}</p>}
                </Card>
              ))}
            </div>
          )
        }
      </Listing>
      {edit && <ContactForm c={edit} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), list.reload())} />}
    </>
  );
}

function ContactForm({ c, onClose, onSaved }) {
  const [v, setV] = useState({ name: c.name || '', category: c.category || '', phone: c.phone || '', altPhone: c.altPhone || '', notes: c.notes || '', position: c.position ?? 0, isActive: c.isActive ?? true });
  const set = (k) => (e) => setV({ ...v, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const { busy, error, run } = useSubmit(async () => {
    const body = { ...v, altPhone: v.altPhone || null, notes: v.notes || null, position: Number(v.position) || 0 };
    if (c.id) await api.patch(`/api/security/contacts/${c.id}`, body);
    else await api.post('/api/security/contacts', body);
    onSaved();
  });
  const fe = fieldErrors(error);
  return (
    <Drawer title={c.id ? 'Edit contact' : 'Add contact'} onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Cancel</button><SubmitButton form="contact" busy={busy}>Save</SubmitButton></>}>
      <form id="contact" onSubmit={run} noValidate>
        {error && !Object.keys(fe).length && <ErrorNote error={error} />}
        <Field label="Name" error={fe.name}><input value={v.name} onChange={set('name')} maxLength={120} placeholder="Main gate, Mowe police division…" /></Field>
        <Field label="Category" error={fe.category}><input value={v.category} onChange={set('category')} maxLength={60} list="contact-categories" /></Field>
        <datalist id="contact-categories">
          {['Security', 'Police', 'Fire service', 'Ambulance', 'Hospital', 'Estate office', 'Power', 'Water'].map((x) => <option key={x} value={x} />)}
        </datalist>
        <div className="form-row">
          <Field label="Phone" error={fe.phone}><input type="tel" value={v.phone} onChange={set('phone')} maxLength={30} /></Field>
          <Field label="Other phone" error={fe.altPhone}><input type="tel" value={v.altPhone} onChange={set('altPhone')} maxLength={30} /></Field>
        </div>
        <Field label="Notes"><input value={v.notes} onChange={set('notes')} maxLength={500} /></Field>
        <Field label="Order" hint="Lower numbers are listed first"><input type="number" min="0" max="999" value={v.position} onChange={set('position')} /></Field>
        <label className="check"><input type="checkbox" checked={v.isActive} onChange={set('isActive')} /> Show to residents</label>
      </form>
    </Drawer>
  );
}
