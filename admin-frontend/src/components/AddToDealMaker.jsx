import React, { useCallback, useEffect, useState } from 'react';
import { dealMakerApi } from '../services/api';
import Modal from './Modal';
import { useToast } from './Toast';

// "Add to Deal Maker" for Contacts, Pipeline and Working List, plus the form it
// opens. Nobody is added to Deal Maker except through this form.

export function moneyText(n) {
  if (!n) return '';
  return n >= 1e6 ? `$${(n / 1e6).toFixed(2).replace(/\.?0+$/, '')}M` : `$${Math.round(n / 1e3)}k`;
}

// "3.2m", "$3,200,000", "950k" -> dollars. Blank or unreadable -> null.
export function readMoney(text) {
  const s = String(text || '').toLowerCase().replace(/[,$\s]/g, '');
  if (!s) return null;
  const m = s.match(/^(\d+(?:\.\d+)?)(m|k)?$/);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === 'm' ? 1e6 : m[2] === 'k' ? 1e3 : 1);
  return n >= 50000 ? Math.round(n) : null;
}

// Who is already on Deal Maker, so buttons can say "On Deal Maker".
export function useDealMakerRefs() {
  const [refs, setRefs] = useState([]);
  const reload = useCallback(() => {
    dealMakerApi.refs().then(d => setRefs(d.refs || [])).catch(() => {});
  }, []);
  useEffect(() => { reload(); }, [reload]);
  const rolesFor = useCallback((source, ref) => refs
    .filter(r => r.contact_source === source && r.contact_ref === String(ref)).map(r => r.role), [refs]);
  return { rolesFor, reload };
}

export function AddToDealMakerButton({ source, contactRef, rolesFor, onAdded, className = 'btn btn-ghost btn-sm', compact }) {
  const [open, setOpen] = useState(false);
  const roles = rolesFor(source, contactRef);
  const on = roles.length > 0;
  return (
    <>
      <button
        type="button"
        className={className}
        title={on ? `On Deal Maker as ${roles.join(' and ')}` : 'Add to Deal Maker'}
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        style={on ? { color: 'var(--success)' } : undefined}
      >
        {on ? (compact ? '✓ Deal Maker' : '✓ On Deal Maker') : (compact ? '+ Deal Maker' : '+ Add to Deal Maker')}
      </button>
      {open && (
        <AddPersonModal
          source={source}
          contactRef={contactRef}
          onClose={() => setOpen(false)}
          onAdded={() => { setOpen(false); onAdded?.(); }}
        />
      )}
    </>
  );
}

// The form: buyer, seller or both; for buyers, what they want (pre-filled).
// Pass `person` (a search result) or source + contactRef to look them up.
export function AddPersonModal({ person: given, source, contactRef, properties, onClose, onAdded }) {
  const { show } = useToast();
  const [person, setPerson] = useState(given || null);
  const [error, setError] = useState('');
  const [roles, setRoles] = useState({ buyer: false, seller: false });
  const [form, setForm] = useState({ budget_min: '', budget_max: '', areas: '', beds_min: '', listing_ref: '' });
  const [conflict, setConflict] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (given) return;
    dealMakerApi.lookup(source, contactRef)
      .then(d => setPerson(d.person))
      .catch(e => setError(e.message));
  }, [given, source, contactRef]);

  useEffect(() => {
    if (!person) return;
    const on = person.on_deal_maker || [];
    setRoles({
      buyer: !on.includes('buyer') && (person.is_buyer || (!person.is_seller && !on.length)),
      seller: !on.includes('seller') && !!person.is_seller,
    });
    const p = person.prefill || {};
    setForm(f => ({
      ...f,
      budget_min: p.budget_min ? moneyText(p.budget_min) : '',
      budget_max: p.budget_max ? moneyText(p.budget_max) : '',
      areas: (p.areas || []).join(', '),
      beds_min: p.beds_min || '',
    }));
  }, [person]);

  const on = person?.on_deal_maker || [];
  const chosen = ['buyer', 'seller'].filter(r => roles[r]);

  async function save(force = false) {
    if (!chosen.length) { setError('Choose buyer, seller or both.'); return; }
    if (form.budget_min && readMoney(form.budget_min) === null) { setError('Budget from: use a price like 2.5m or 2,500,000.'); return; }
    if (form.budget_max && readMoney(form.budget_max) === null) { setError('Budget up to: use a price like 3.2m or 3,200,000.'); return; }
    setSaving(true);
    setError('');
    try {
      const r = await dealMakerApi.add({
        source: person.source, ref: person.ref, roles: chosen, force,
        budget_min: readMoney(form.budget_min), budget_max: readMoney(form.budget_max),
        areas: form.areas, beds_min: form.beds_min || null, listing_ref: form.listing_ref || null,
      });
      show(`${person.name} added to Deal Maker as ${r.added.join(' and ')}`, 'success');
      onAdded?.();
    } catch (e) {
      if (/same phone number/.test(e.message)) setConflict(e.message);
      else setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }));
  const RoleChip = ({ role, label, color }) => {
    const already = on.includes(role);
    return (
      <button
        type="button"
        disabled={already}
        aria-pressed={roles[role]}
        onClick={() => setRoles(r => ({ ...r, [role]: !r[role] }))}
        className="dm-role-chip"
        style={{ '--chip': color, opacity: already ? 0.55 : 1 }}
      >
        <span>{roles[role] || already ? '✓' : '+'}</span> {label}{already ? ' (already on)' : ''}
      </button>
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={person ? `Add ${person.name} to Deal Maker` : 'Add to Deal Maker'}
      size="md"
      footer={person && (
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          {conflict
            ? <button className="btn btn-primary" disabled={saving} onClick={() => save(true)}>Yes, add as a separate person</button>
            : <button className="btn btn-primary" disabled={saving || !chosen.length} onClick={() => save(false)}>{saving ? 'Adding…' : 'Add to Deal Maker'}</button>}
        </>
      )}
    >
      {!person && !error && <p className="text-muted">Loading…</p>}
      {error && <p className="dm-error" role="alert">{error}</p>}
      {person && (
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            {person.where}{person.detail ? ` · ${person.detail}` : ''}
          </div>
          {person.dnc?.blocked && (
            <p className="dm-dnc" role="note"><b>Do not contact.</b> {person.dnc.reason}. You can add them, but Call and Text will be blocked.</p>
          )}
          {conflict && (
            <p className="dm-warn" role="alert">{conflict} Is this a different person? Deal Maker never merges people by itself.</p>
          )}
          <div>
            <div className="form-label" style={{ marginBottom: 6 }}>Add as</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <RoleChip role="buyer" label="Buyer" color="#2563eb" />
              <RoleChip role="seller" label="Seller" color="#dc2626" />
            </div>
          </div>
          {roles.buyer && (
            <div className="dm-brief">
              <div className="dm-brief-title">WHAT THEY WANT</div>
              <div className="dm-form-grid">
                <label className="form-group"><span className="form-label">Budget from</span>
                  <input className="form-input" value={form.budget_min} onChange={set('budget_min')} placeholder="e.g. 2.5m" /></label>
                <label className="form-group"><span className="form-label">Budget up to</span>
                  <input className="form-input" value={form.budget_max} onChange={set('budget_max')} placeholder="e.g. 3.2m" /></label>
                <label className="form-group dm-wide"><span className="form-label">Areas (comma between each)</span>
                  <input className="form-input" value={form.areas} onChange={set('areas')} placeholder="e.g. Sorrento, Broadbeach Waters" /></label>
                <label className="form-group"><span className="form-label">Beds (at least)</span>
                  <input className="form-input" inputMode="numeric" value={form.beds_min} onChange={set('beds_min')} placeholder="e.g. 4" /></label>
              </div>
            </div>
          )}
          {roles.seller && properties && (
            <label className="form-group"><span className="form-label">Their off-market property (optional)</span>
              <select className="form-input" value={form.listing_ref} onChange={set('listing_ref')}>
                <option value="">Not on Off-Market yet</option>
                {properties.map(p => <option key={p.id} value={p.id}>{p.address}{p.suburb ? `, ${p.suburb}` : ''}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
    </Modal>
  );
}
