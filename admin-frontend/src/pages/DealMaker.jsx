import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { adamLogin, dealMakerApi, getAdminKey } from '../services/api';
import { useToast } from '../components/Toast';
import Modal from '../components/Modal';
import { AddPersonModal, moneyText, readMoney } from '../components/AddToDealMaker';
import './DealMaker.css';

// Deal Maker: only the buyers and sellers Adam is working with right now, and
// the off-market properties linked to them. Nobody appears here automatically,
// and nothing is ever sent without Adam pressing send.

const STEPS = ['linked', 'sent', 'interested', 'inspecting', 'offer', 'done'];
const STEP_LABEL = { linked: 'Linked', sent: 'Sent', interested: 'Interested', inspecting: 'Inspecting', offer: 'Offer', done: 'Done', passed: 'Passed' };
const PASSED = [['price', 'Price'], ['location', 'Location'], ['house', 'The house'], ['timing', 'Timing'], ['other', 'Other']];
const REMOVE = [['deal_done', 'Deal done'], ['paused', 'Paused'], ['not_proceeding', 'Not proceeding']];
const AUTHORITY = { signed: 'Authority signed', other_agent: 'Through another agent', not_confirmed: 'Authority not confirmed' };
const DEFAULT_TEXT = "Hi {{name}}, it's Adam from Ray White Malan + Co. I have an off-market home that could suit you: {{address}}. Have a look here: {{link}}";
const TEXT_KEY = 'deal_maker_text';

// ── Small helpers ────────────────────────────────────────────────────────────
function smsPhone(phone) {
  let digits = String(phone || '').replace(/[^+0-9]/g, '');
  if (digits.startsWith('0')) digits = '+61' + digits.slice(1);
  return digits;
}
const cleanSuburb = s => String(s || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
function readBeds(text) {
  const m = String(text || '').match(/\d+/);
  const n = m ? Number(m[0]) : null;
  return n > 0 && n < 50 ? n : null;
}
function todayISO() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function daysSince(when) {
  if (!when) return null;
  const a = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(when));
  return Math.max(0, Math.round((Date.parse(todayISO()) - Date.parse(a)) / 86400000));
}
const dayText = d => (d === 0 ? 'Today' : d === 1 ? '1 day' : `${d} days`);
function shortDate(iso) {
  if (!iso) return '';
  const today = todayISO();
  if (iso === today) return 'today';
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
}

// Same scoring as the server (server/dealMaker/logic.js), so the dock can sort instantly.
function matchFor(buyer, p) {
  const price = p.price;
  const beds = readBeds(p.beds);
  const budget = buyer.budget_max;
  const areas = (buyer.areas || []).map(cleanSuburb).filter(Boolean);
  const reasons = [];
  const missing = [];
  let earned = 0;
  let possible = 0;
  if (price && budget) {
    possible += 50;
    if (price.min > budget * 1.1) return { score: -1, level: 'over', label: 'Over budget', reasons: [`${moneyText(price.min)} is over their ${moneyText(budget)} budget`], missing: [] };
    if (price.min <= budget) { earned += 50; reasons.push('In budget'); } else { earned += 25; reasons.push('Up to 10% over budget'); }
  } else missing.push(price ? 'budget' : 'price');
  if (areas.length && p.suburb) {
    possible += 30;
    if (areas.includes(cleanSuburb(p.suburb))) { earned += 30; reasons.push(`Wants ${p.suburb}`); } else reasons.push(`Not one of their areas`);
  } else missing.push(areas.length ? 'suburb' : 'areas');
  if (beds && buyer.beds_min) {
    possible += 20;
    if (beds >= buyer.beds_min) { earned += 20; reasons.push(`${beds} beds`); } else reasons.push(`Only ${beds} beds (wants ${buyer.beds_min}+)`);
  } else missing.push(beds ? 'beds wanted' : 'beds');
  const score = possible ? Math.round((earned / possible) * 100) : 0;
  let level = score >= 80 ? 'strong' : score >= 50 ? 'possible' : 'weak';
  if (missing.length && level === 'strong') level = 'possible';
  if (!possible) level = 'unknown';
  return { score, level, label: { strong: 'Strong match', possible: 'Possible', weak: 'Weak', unknown: 'Not enough to go on' }[level], reasons, missing };
}

function wantsText(b) {
  const budget = b.budget_max ? (b.budget_min ? `${moneyText(b.budget_min)}–${moneyText(b.budget_max)}` : `Up to ${moneyText(b.budget_max)}`) : 'Budget not set';
  const beds = b.beds_min ? `${b.beds_min}+ bed` : 'Beds not set';
  return { line1: `${budget} · ${beds}`, line2: b.areas?.length ? b.areas.join(', ') : 'Areas not set' };
}

function Photo({ p, className = '' }) {
  if (p?.photo) return <img className={`dm-photo ${className}`} src={p.photo} alt="" loading="lazy" />;
  return <span className={`dm-photo dm-photo-none ${className}`} aria-hidden="true">🏠</span>;
}

function Heat({ when }) {
  const d = daysSince(when);
  if (d === null) return null;
  const cls = d > 7 ? 'dm-heat-red' : d > 3 ? 'dm-heat-amber' : 'dm-heat-green';
  return <span className={`dm-heat ${cls}`} title="Days since last contact">{dayText(d)}</span>;
}

// ── Page ────────────────────────────────────────────────────────────────────
export default function DealMaker() {
  const { show } = useToast();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [pick, setPick] = useState(null);
  const [dragging, setDragging] = useState(null);
  const [dropOn, setDropOn] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [adding, setAdding] = useState(null);
  const [stepFor, setStepFor] = useState(null);       // match being moved
  const [removing, setRemoving] = useState(null);     // person
  const [editing, setEditing] = useState(null);       // person
  const [texting, setTexting] = useState(null);       // { person, matchId }
  const [confirm, setConfirm] = useState(null);       // { kind: 'text'|'call', person, matchId, message }
  const [historyFor, setHistoryFor] = useState(null); // person
  const [notesFor, setNotesFor] = useState(null); // person

  const load = useCallback(async () => {
    try {
      const d = await dealMakerApi.load();
      setData(d);
      setLoadError('');
    } catch (e) {
      setLoadError(e.message || 'Could not load Deal Maker');
    }
  }, []);

  useEffect(() => {
    // Off-market photos are served by the Off-Market app, which has its own
    // login (same password), so sign into it first, as the Off-Market page does.
    adamLogin(getAdminKey()).finally(load);
  }, [load]);

  const people = data?.people || [];
  const buyers = people.filter(p => p.role === 'buyer');
  const sellers = people.filter(p => p.role === 'seller');
  const matches = data?.matches || [];
  const properties = data?.properties || [];
  const propById = useMemo(() => new Map(properties.map(p => [p.id, p])), [properties]);
  const dock = properties.filter(p => p.inDock);
  const picked = buyers.find(b => b.id === pick) || null;

  // Optimistic change: apply now, roll back with a message if saving fails.
  async function optimistic(change, save, failMsg) {
    const before = data;
    setData(d => change(d));
    try {
      return await save();
    } catch (e) {
      setData(before);
      show(`${failMsg}: ${e.message}`, 'error', 5000);
      return null;
    }
  }

  async function link(buyerId, listingRef) {
    const b = buyers.find(x => x.id === buyerId);
    const p = propById.get(listingRef);
    if (!b || !p) return;
    if (matches.some(m => m.buyer_id === buyerId && m.listing_ref === listingRef)) { show('Already linked', 'warning'); return; }
    const temp = { id: `tmp-${Date.now()}`, buyer_id: buyerId, listing_ref: listingRef, step: 'linked' };
    const r = await optimistic(
      d => ({ ...d, matches: [...d.matches, temp] }),
      () => dealMakerApi.link(buyerId, listingRef),
      'Could not link',
    );
    if (r?.match) {
      setData(d => ({ ...d, matches: d.matches.map(m => (m.id === temp.id ? r.match : m)) }));
      show(`${p.address} linked to ${b.name}`, 'success');
    }
  }

  async function setStep(match, step, passedReason) {
    setStepFor(null);
    const r = await optimistic(
      d => ({ ...d, matches: d.matches.map(m => (m.id === match.id ? { ...m, step, passed_reason: passedReason || null } : m)) }),
      () => dealMakerApi.setStep(match.id, { step, passed_reason: passedReason }),
      'Could not change the step',
    );
    if (r) load();
  }

  async function removePerson(person, reason) {
    setRemoving(null);
    const r = await optimistic(
      d => ({ ...d, people: d.people.filter(p => p.id !== person.id), matches: d.matches.filter(m => m.buyer_id !== person.id) }),
      () => dealMakerApi.updatePerson(person.id, { status: 'removed', removed_reason: reason }),
      'Could not remove',
    );
    if (r) { show(`${person.name} taken off Deal Maker. Their contact and history are kept.`, 'success'); if (pick === person.id) setPick(null); load(); }
  }

  async function todoDone(todo) {
    const r = await optimistic(
      d => ({ ...d, todos: d.todos.filter(t => t.key !== todo.key) }),
      async () => {
        await dealMakerApi.log({ type: 'todo_done', person_id: todo.person_id, note: todo.key });
        if (todo.kind === 'due') await dealMakerApi.updatePerson(todo.person_id, { next_action: null, next_action_at: null });
        return true;
      },
      'Could not save',
    );
    if (r) load();
  }

  async function keep(person) {
    const r = await optimistic(
      d => ({ ...d, people: d.people.map(p => (p.id === person.id ? { ...p, last_activity_at: new Date().toISOString() } : p)) }),
      () => dealMakerApi.log({ type: 'kept', person_id: person.id, note: 'Still working with them' }),
      'Could not save',
    );
    if (r) show(`Keeping ${person.name}`, 'success');
  }

  async function setAuthority(listingRef, authority) {
    await optimistic(
      d => ({ ...d, properties: d.properties.map(p => (p.id === listingRef ? { ...p, authority } : p)) }),
      () => dealMakerApi.setAuthority(listingRef, authority),
      'Could not save',
    );
  }

  function startCall(person) {
    if (person.dnc.blocked) { show(person.dnc.reason, 'error'); return; }
    if (!person.phone) { show('No phone number for this person', 'error'); return; }
    window.location.href = `tel:${smsPhone(person.phone)}`;
    setConfirm({ kind: 'call', person });
  }

  function startText(person, matchId) {
    if (person.dnc.blocked) { show(person.dnc.reason, 'error'); return; }
    if (!person.phone) { show('No phone number for this person', 'error'); return; }
    setTexting({ person, matchId });
  }

  async function confirmContact(c, yes) {
    setConfirm(null);
    if (!yes) return;
    const r = await optimistic(
      d => ({
        ...d,
        people: d.people.map(p => (p.id === c.person.id ? { ...p, last_contact_at: new Date().toISOString() } : p)),
        matches: c.matchId ? d.matches.map(m => (m.id === c.matchId && m.step === 'linked' ? { ...m, step: 'sent' } : m)) : d.matches,
      }),
      () => dealMakerApi.log({ type: c.kind, person_id: c.person.id, match_id: c.matchId || null, note: c.message || '' }),
      'Could not save',
    );
    if (r) { show(c.kind === 'text' ? 'Text logged' : 'Call logged', 'success'); load(); }
  }

  // Drag a property onto a buyer (desktop); Link button does the same on phones.
  const dropProps = (buyer) => ({
    onDragOver: (e) => { if (dragging) { e.preventDefault(); setDropOn(buyer.id); } },
    onDragLeave: () => setDropOn(v => (v === buyer.id ? null : v)),
    onDrop: (e) => { e.preventDefault(); setDropOn(null); const id = dragging || e.dataTransfer.getData('text/plain'); setDragging(null); if (id) link(buyer.id, id); },
  });

  const dockSorted = useMemo(() => {
    const list = dock.map(p => ({ p, m: picked ? matchFor(picked, p) : null }));
    if (picked) list.sort((a, b) => b.m.score - a.m.score);
    return list;
  }, [dock, picked]);

  // ── Render ──
  if (loadError && !data) {
    return (
      <div className="dm-page"><div className="page-content">
        <div className="dm-state" role="alert"><h2>Deal Maker didn't load</h2><p>{loadError}</p><button className="btn btn-primary" onClick={load}>Try again</button></div>
      </div></div>
    );
  }

  return (
    <div className="dm-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Deal Maker</h1>
          <div className="dm-sub">Only the people you're working with right now.</div>
        </div>
        <button className="btn btn-primary" onClick={() => setSearchOpen(true)}>+ Add person</button>
      </div>

      <div className="page-content dm-content">
        {!data ? (
          <div className="dm-state"><p>Loading Deal Maker…</p></div>
        ) : !people.length ? (
          <div className="dm-state">
            <h2>Nobody here yet.</h2>
            <p>Add someone you're working with right now.</p>
            <button className="btn btn-primary" onClick={() => setSearchOpen(true)}>+ Add person</button>
          </div>
        ) : (
          <>
            <section className="dm-today" aria-label="Do these next">
              <h2>Do these next</h2>
              {data.todos.length ? (
                <ol>
                  {data.todos.map((t, i) => (
                    <li key={t.key}>
                      <span className={`dm-todo-kind dm-todo-${t.kind}`}>{{ due: 'Due', inspect: 'Book', quiet: 'Call', strong: 'Match' }[t.kind]}</span>
                      <span className="dm-todo-text">{i + 1}. {t.text}</span>
                      {t.kind === 'strong' && <button className="btn btn-secondary btn-sm" onClick={() => link(t.person_id, t.listing_ref)}>Link</button>}
                      <button className="btn btn-secondary btn-sm" onClick={() => todoDone(t)}>Done</button>
                    </li>
                  ))}
                </ol>
              ) : <p className="dm-muted">Nothing urgent. Nice work.</p>}
            </section>

            <div className="dm-cols">
              <section aria-label="Buyers">
                <div className="dm-colh dm-colh-buyer">Buyers <i>{buyers.length}</i></div>
                {!buyers.length && <div className="dm-empty">No buyers yet</div>}
                {buyers.map(b => {
                  const w = wantsText(b);
                  const linked = matches.filter(m => m.buyer_id === b.id);
                  const quiet = daysSince(b.last_activity_at || b.last_contact_at || b.created_at) >= 14;
                  return (
                    <article
                      key={b.id}
                      className={`dm-card dm-buyer${pick === b.id ? ' is-picked' : ''}${dropOn === b.id ? ' is-drop' : ''}`}
                      onClick={(e) => { if (!e.target.closest('button,a,select,input')) setPick(pick === b.id ? null : b.id); }}
                      {...dropProps(b)}
                    >
                      <div className="dm-top">
                        <button type="button" className="dm-name" aria-pressed={pick === b.id} onClick={() => setPick(pick === b.id ? null : b.id)} title="Show best matches in the dock">{b.name}</button>
                        <Heat when={b.last_contact_at || b.created_at} />
                      </div>
                      {b.dnc.blocked && <div className="dm-dnc-badge" title={b.dnc.reason}>Do not contact</div>}
                      {b.contact_missing && <div className="dm-warn-line">Contact was deleted</div>}
                      <div className="dm-want">{w.line1}<br />{w.line2}</div>
                      {linked.length ? linked.map(m => {
                        const p = propById.get(m.listing_ref);
                        return (
                          <div key={m.id} className="dm-link-row">
                            <Photo p={p} className="dm-thumb" />
                            <span className="dm-link-addr">{p ? p.address : 'No longer available'}</span>
                            <button type="button" className={`dm-step dm-step-${m.step}`} onClick={() => setStepFor({ match: m, buyer: b, property: p })} title="Change step">
                              {STEP_LABEL[m.step]}{m.step === 'passed' && m.passed_reason ? `: ${m.passed_reason}` : ''}
                            </button>
                          </div>
                        );
                      }) : <div className="dm-empty">{pick === b.id ? 'Press Link on a property below' : 'Drag a property here, or tap the name'}</div>}
                      <NextLine person={b} onEdit={() => setEditing(b)} />
                      <LastNote person={b} onOpen={() => setNotesFor(b)} />
                      {quiet && <StillWorking person={b} onKeep={() => keep(b)} onRemove={() => setRemoving(b)} />}
                      <div className="dm-actions">
                        <button className="btn btn-secondary btn-sm" disabled={b.dnc.blocked || !b.phone} onClick={() => startCall(b)}>Call</button>
                        <button className="btn btn-secondary btn-sm" disabled={b.dnc.blocked || !b.phone} onClick={() => startText(b, linked.find(m => m.step === 'linked')?.id || linked[0]?.id)}>Text</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setEditing(b)}>Edit</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setNotesFor(b)}>Notes{b.note_count ? ` (${b.note_count})` : ''}</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setHistoryFor(b)}>History</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setRemoving(b)}>Remove</button>
                      </div>
                    </article>
                  );
                })}
              </section>

              <section aria-label="Sellers">
                <div className="dm-colh dm-colh-seller">Sellers <i>{sellers.length}</i></div>
                {!sellers.length && <div className="dm-empty">No sellers yet</div>}
                {sellers.map(s => {
                  const p = s.listing_ref ? propById.get(s.listing_ref) : null;
                  const linked = p ? matches.filter(m => m.listing_ref === p.id) : [];
                  const quiet = daysSince(s.last_activity_at || s.last_contact_at || s.created_at) >= 14;
                  return (
                    <article key={s.id} className="dm-card">
                      <div className="dm-top"><span className="dm-name-text">{s.name}</span><Heat when={s.last_contact_at || s.created_at} /></div>
                      {s.dnc.blocked && <div className="dm-dnc-badge" title={s.dnc.reason}>Do not contact</div>}
                      {p ? (
                        <>
                          <div className="dm-seller-prop">
                            <Photo p={p} className="dm-seller-photo" />
                            <div>
                              <strong>{p.address}</strong>
                              <div className="dm-muted">{p.suburb}{p.suburb ? ' · ' : ''}{p.priceText}{p.status !== 'available' ? ` · ${p.status === 'under_offer' ? 'Under offer' : 'Sold'}` : ''}</div>
                              <select className="dm-authority" aria-label="Authority to market" value={p.authority} onChange={e => setAuthority(p.id, e.target.value)}>
                                {Object.entries(AUTHORITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                              </select>
                            </div>
                          </div>
                          {linked.length ? linked.map(m => {
                            const buyer = buyers.find(x => x.id === m.buyer_id);
                            return (
                              <div key={m.id} className="dm-link-row">
                                <span className="dm-link-addr">{buyer ? buyer.name : 'Buyer'}</span>
                                <span className={`dm-step dm-step-${m.step}`}>{STEP_LABEL[m.step]}</span>
                              </div>
                            );
                          }) : <div className="dm-empty">No buyers linked yet</div>}
                        </>
                      ) : s.listing_ref ? (
                        <div className="dm-warn-line">Their property is no longer available on Off-Market.</div>
                      ) : (
                        <div className="dm-seller-none">
                          <div className="dm-muted">Property not on Off-Market yet</div>
                          <div className="dm-actions">
                            <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/off-market?new=${encodeURIComponent(s.contact_address || '')}`)}>+ Add to Off-Market</button>
                            {properties.length > 0 && (
                              <select className="dm-authority" aria-label="Choose their off-market property" value="" onChange={async e => {
                                const ref = e.target.value;
                                await optimistic(d => ({ ...d, people: d.people.map(x => (x.id === s.id ? { ...x, listing_ref: ref } : x)) }),
                                  () => dealMakerApi.updatePerson(s.id, { listing_ref: ref }), 'Could not save');
                              }}>
                                <option value="">Already listed? Choose it…</option>
                                {properties.map(x => <option key={x.id} value={x.id}>{x.address}</option>)}
                              </select>
                            )}
                          </div>
                        </div>
                      )}
                      <NextLine person={s} onEdit={() => setEditing(s)} />
                      {quiet && <StillWorking person={s} onKeep={() => keep(s)} onRemove={() => setRemoving(s)} />}
                      <div className="dm-actions">
                        <button className="btn btn-secondary btn-sm" disabled={s.dnc.blocked || !s.phone} onClick={() => startCall(s)}>Call</button>
                        <button className="btn btn-secondary btn-sm" disabled={s.dnc.blocked || !s.phone} onClick={() => startText(s, null)}>Text</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setEditing(s)}>Edit</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setNotesFor(s)}>Notes{s.note_count ? ` (${s.note_count})` : ''}</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setHistoryFor(s)}>History</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setRemoving(s)}>Remove</button>
                      </div>
                    </article>
                  );
                })}
              </section>
            </div>
          </>
        )}
      </div>

      {data && (
        <section className="dm-dock" aria-label="Off-market properties">
          <div className="dm-dock-head">
            <h2>{picked ? `Best matches for ${picked.name}` : `Off-market properties (${dock.length})`}</h2>
            {picked && <button className="btn btn-ghost btn-sm" onClick={() => setPick(null)}>Clear</button>}
            <Link className="btn btn-secondary btn-sm dm-dock-all" to="/off-market">View all off-market ↗</Link>
          </div>
          {dock.length ? (
            <div className="dm-strip">
              {dockSorted.map(({ p, m }) => {
                const isLinked = picked && matches.some(x => x.buyer_id === picked.id && x.listing_ref === p.id);
                return (
                  <div
                    key={p.id}
                    className={`dm-prop${m?.level === 'strong' ? ' is-strong' : ''}`}
                    draggable
                    onDragStart={(e) => { setDragging(p.id); e.dataTransfer.setData('text/plain', p.id); }}
                    onDragEnd={() => { setDragging(null); setDropOn(null); }}
                  >
                    <div className="dm-prop-pic">
                      <Photo p={p} />
                      {m && <em className={`dm-match dm-match-${m.level}`}>{m.label}</em>}
                    </div>
                    <div className="dm-prop-body">
                      <strong>{p.address}</strong>
                      <small>{p.suburb}</small>
                      <small>{p.priceText}{readBeds(p.beds) ? ` · ${readBeds(p.beds)} bed` : ''}{p.status === 'under_offer' ? ' · Under offer' : ''}</small>
                      {m && <small className="dm-reason">{[...m.reasons, ...(m.missing.length ? [`Missing: ${m.missing.join(', ')}`] : [])].join(' · ')}</small>}
                      {picked && (
                        <button className={`btn btn-sm ${isLinked ? 'btn-secondary' : 'btn-primary'}`} disabled={isLinked} onClick={() => link(picked.id, p.id)}>
                          {isLinked ? 'Linked' : `Link to ${picked.first_name}`}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : <p className="dm-muted">No available off-market properties. <Link to="/off-market">Add one on Off-Market</Link>.</p>}
          {!picked && buyers.length > 0 && dock.length > 0 && <p className="dm-dock-hint">Tap a buyer to see their best matches here.</p>}
        </section>
      )}

      {/* ── Modals ── */}
      {searchOpen && <SearchModal onClose={() => setSearchOpen(false)} onChoose={(person) => { setSearchOpen(false); setAdding(person); }} />}
      {adding && <AddPersonModal person={adding} properties={properties} onClose={() => setAdding(null)} onAdded={() => { setAdding(null); load(); }} />}
      {stepFor && <StepModal {...stepFor} onClose={() => setStepFor(null)} onStep={setStep} onText={() => { const s = stepFor; setStepFor(null); startText(s.buyer, s.match.id); }} />}
      {removing && (
        <Modal open onClose={() => setRemoving(null)} title={`Take ${removing.name} off Deal Maker?`} size="sm">
          <p className="dm-muted" style={{ marginBottom: 12 }}>Their contact and history are kept. Why?</p>
          <div className="dm-choice">{REMOVE.map(([k, label]) => <button key={k} className="btn btn-secondary" onClick={() => removePerson(removing, k)}>{label}</button>)}</div>
        </Modal>
      )}
      {editing && <EditModal person={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {texting && (
        <TextModal
          {...texting}
          matches={matches.filter(m => m.buyer_id === texting.person.id)}
          propById={propById}
          onAuthority={setAuthority}
          onClose={() => setTexting(null)}
          onOpened={(message, matchId) => { const t = texting; setTexting(null); setConfirm({ kind: 'text', person: t.person, matchId, message }); }}
        />
      )}
      {confirm && (
        <Modal open onClose={() => confirmContact(confirm, false)} title={confirm.kind === 'text' ? `Did you send the text to ${confirm.person.first_name}?` : `Did you speak to ${confirm.person.first_name}?`} size="sm"
          footer={<><button className="btn btn-secondary" onClick={() => confirmContact(confirm, false)}>No</button><button className="btn btn-primary" onClick={() => confirmContact(confirm, true)}>{confirm.kind === 'text' ? 'Yes, I sent it' : 'Yes, log the call'}</button></>}>
          <p className="dm-muted">{confirm.kind === 'text' ? 'Nothing is marked Sent until you say so.' : 'This updates their days since last contact.'}</p>
        </Modal>
      )}
      {historyFor && <HistoryModal person={historyFor} onClose={() => setHistoryFor(null)} />}
      {notesFor && <NotesModal person={notesFor} onClose={() => setNotesFor(null)} onSaved={load} />}
    </div>
  );
}

function NextLine({ person, onEdit }) {
  const today = todayISO();
  const due = person.next_action_at && person.next_action_at <= today;
  return (
    <div className="dm-next">
      <b>Next:</b>{' '}
      {person.next_action
        ? <>{person.next_action}{person.next_action_at && <span className={due ? 'dm-due' : 'dm-muted'}> · {person.next_action_at < today ? 'overdue, ' : ''}{shortDate(person.next_action_at)}</span>}</>
        : <button type="button" className="dm-linklike" onClick={onEdit}>Set a next action</button>}
    </div>
  );
}

function StillWorking({ person, onKeep, onRemove }) {
  return (
    <div className="dm-still" role="note">
      <span>No activity for 14 days. Still working with {person.first_name}?</span>
      <button className="btn btn-secondary btn-sm" onClick={onKeep}>Keep</button>
      <button className="btn btn-ghost btn-sm" onClick={onRemove}>Remove</button>
    </div>
  );
}

function SearchModal({ onClose, onChoose }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [error, setError] = useState('');
  const timer = useRef();
  useEffect(() => {
    clearTimeout(timer.current);
    if (q.trim().length < 2) { setResults(null); return undefined; }
    timer.current = setTimeout(() => {
      dealMakerApi.search(q.trim()).then(d => { setResults(d.results); setError(''); }).catch(e => setError(e.message));
    }, 250);
    return () => clearTimeout(timer.current);
  }, [q]);
  return (
    <Modal open onClose={onClose} title="Add someone you're working with" size="md">
      <input className="form-input" autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Name, phone or address" aria-label="Search Contacts and Working List" />
      <p className="dm-muted" style={{ margin: '6px 0 10px', fontSize: 12 }}>Searches Contacts and Working List.</p>
      {error && <p className="dm-error" role="alert">{error}</p>}
      {results && !results.length && <p className="dm-muted">No one found. Add them in Contacts first.</p>}
      <div className="dm-results">
        {(results || []).map(r => (
          <button key={`${r.source}-${r.ref}`} type="button" className="dm-result" onClick={() => onChoose(r)}>
            <span><strong>{r.name}</strong> <small className="dm-muted">{r.where}</small></span>
            <small className="dm-muted">{[r.phone, r.detail].filter(Boolean).join(' · ')}</small>
            {r.on_deal_maker.length > 0 && <small className="dm-on">On Deal Maker as {r.on_deal_maker.join(' and ')}</small>}
            {r.dnc.blocked && <small className="dm-dnc-text">Do not contact</small>}
          </button>
        ))}
      </div>
    </Modal>
  );
}

function StepModal({ match, buyer, property, onClose, onStep, onText }) {
  const [passing, setPassing] = useState(false);
  return (
    <Modal open onClose={onClose} title={`${buyer.name} · ${property ? property.address : 'Property'}`} size="sm">
      {passing ? (
        <>
          <p className="dm-muted" style={{ marginBottom: 10 }}>Why did they pass?</p>
          <div className="dm-choice">{PASSED.map(([k, l]) => <button key={k} className="btn btn-secondary" onClick={() => onStep(match, 'passed', k)}>{l}</button>)}</div>
        </>
      ) : (
        <>
          <p className="dm-muted" style={{ marginBottom: 10 }}>Now: <b>{STEP_LABEL[match.step]}</b>. Move to:</p>
          <div className="dm-choice">
            {STEPS.filter(s => s !== match.step).map(s => (s === 'sent' && match.step === 'linked'
              ? <button key={s} className="btn btn-secondary" onClick={onText}>Sent (text it first)</button>
              : <button key={s} className="btn btn-secondary" onClick={() => onStep(match, s)}>{STEP_LABEL[s]}{STEPS.indexOf(s) < STEPS.indexOf(match.step) ? ' (back)' : ''}</button>))}
            {match.step !== 'passed' && <button className="btn btn-ghost" onClick={() => setPassing(true)}>Passed…</button>}
          </div>
        </>
      )}
    </Modal>
  );
}

function EditModal({ person, onClose, onSaved }) {
  const { show } = useToast();
  const [f, setF] = useState({
    budget_min: person.budget_min ? moneyText(person.budget_min) : '',
    budget_max: person.budget_max ? moneyText(person.budget_max) : '',
    areas: (person.areas || []).join(', '),
    beds_min: person.beds_min || '',
    next_action: person.next_action || '',
    next_action_at: person.next_action_at || '',
    dnc_status: person.dnc_status || 'unknown',
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = k => e => setF(x => ({ ...x, [k]: e.target.value }));
  async function save() {
    const body = { next_action: f.next_action, next_action_at: f.next_action_at || null, dnc_status: f.dnc_status };
    if (person.role === 'buyer') {
      if (f.budget_min && readMoney(f.budget_min) === null) { setError('Budget from: use a price like 2.5m.'); return; }
      if (f.budget_max && readMoney(f.budget_max) === null) { setError('Budget up to: use a price like 3.2m.'); return; }
      Object.assign(body, { budget_min: readMoney(f.budget_min), budget_max: readMoney(f.budget_max), areas: f.areas, beds_min: f.beds_min || null });
    }
    setSaving(true);
    try {
      await dealMakerApi.updatePerson(person.id, body);
      show('Saved', 'success');
      onSaved();
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  }
  return (
    <Modal open onClose={onClose} title={`Edit ${person.name}`} size="md"
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button></>}>
      {error && <p className="dm-error" role="alert">{error}</p>}
      <div className="dm-form-grid">
        <label className="form-group dm-wide"><span className="form-label">Next action</span>
          <input className="form-input" value={f.next_action} onChange={set('next_action')} placeholder="e.g. Call to confirm Saturday inspection" maxLength={300} /></label>
        <label className="form-group"><span className="form-label">Due</span>
          <input className="form-input" type="date" value={f.next_action_at} onChange={set('next_action_at')} /></label>
        <label className="form-group"><span className="form-label">Contact permission</span>
          <select className="form-input" value={f.dnc_status} onChange={set('dnc_status')}>
            <option value="unknown">Not checked</option>
            <option value="clear">OK to contact</option>
            <option value="do_not_contact">Do not contact</option>
          </select></label>
        {person.role === 'buyer' && (
          <>
            <label className="form-group"><span className="form-label">Budget from</span><input className="form-input" value={f.budget_min} onChange={set('budget_min')} placeholder="e.g. 2.5m" /></label>
            <label className="form-group"><span className="form-label">Budget up to</span><input className="form-input" value={f.budget_max} onChange={set('budget_max')} placeholder="e.g. 3.2m" /></label>
            <label className="form-group dm-wide"><span className="form-label">Areas (comma between each)</span><input className="form-input" value={f.areas} onChange={set('areas')} /></label>
            <label className="form-group"><span className="form-label">Beds (at least)</span><input className="form-input" inputMode="numeric" value={f.beds_min} onChange={set('beds_min')} /></label>
          </>
        )}
      </div>
      {person.dnc.blocked && person.dnc_status !== 'do_not_contact' && <p className="dm-dnc" style={{ marginTop: 12 }}>{person.dnc.reason}. Change that in {person.source === 'contact' ? 'Contacts' : 'Working List'}.</p>}
    </Modal>
  );
}

function TextModal({ person, matchId: firstMatch, matches, propById, onAuthority, onClose, onOpened }) {
  const [matchId, setMatchId] = useState(firstMatch || '');
  const [template, setTemplate] = useState(() => localStorage.getItem(TEXT_KEY) || DEFAULT_TEXT);
  const match = matches.find(m => String(m.id) === String(matchId));
  const property = match ? propById.get(match.listing_ref) : null;
  const link = property?.clientLink ? `${window.location.origin}${property.clientLink}` : '';
  // With no property chosen, start from a plain greeting instead of the property message.
  const message = !property ? `Hi ${person.first_name}, it's Adam from Ray White Malan + Co. ` : template
    .replaceAll('{{name}}', person.first_name)
    .replaceAll('{{address}}', property ? property.address : '')
    .replaceAll('{{link}}', link)
    .replace(/\s+([.,])/g, '$1')
    .trim();
  const [edited, setEdited] = useState(null);
  const text = edited ?? message;
  const authorityWarning = property && property.authority !== 'signed';

  function open() {
    localStorage.setItem(TEXT_KEY, template);
    window.location.href = `sms:${smsPhone(person.phone)}?&body=${encodeURIComponent(text)}`;
    onOpened(text, match ? match.id : null);
  }
  async function copy() {
    try { await navigator.clipboard.writeText(text); } catch { /* ignore */ }
    onOpened(text, match ? match.id : null);
  }

  return (
    <Modal open onClose={onClose} title={`Text ${person.name}`} size="md"
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-secondary" onClick={copy} disabled={!text.trim()}>Copy text</button><button className="btn btn-primary" onClick={open} disabled={!text.trim()}>Open in Messages</button></>}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div className="dm-muted" style={{ fontSize: 13 }}>To {person.phone}</div>
        {matches.length > 0 && (
          <label className="form-group"><span className="form-label">Property</span>
            <select className="form-input" value={matchId} onChange={e => { setMatchId(e.target.value); setEdited(null); }}>
              <option value="">No property</option>
              {matches.map(m => { const p = propById.get(m.listing_ref); return <option key={m.id} value={m.id}>{p ? p.address : 'No longer available'} ({STEP_LABEL[m.step]})</option>; })}
            </select>
          </label>
        )}
        {property && !property.clientLink && <p className="dm-warn">This property has no private client link yet. Open it once on Off-Market to create one.</p>}
        {authorityWarning && (
          <div className="dm-warn" role="alert">
            <b>{AUTHORITY[property.authority]}.</b> Check you can market {property.address} before sending. You can still send.
            <select className="dm-authority" aria-label="Authority to market" value={property.authority} onChange={e => onAuthority(property.id, e.target.value)} style={{ marginLeft: 8 }}>
              {Object.entries(AUTHORITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
        )}
        <label className="form-group"><span className="form-label">Message (edit before sending)</span>
          <textarea className="form-input" rows={6} value={text} onChange={e => setEdited(e.target.value)} />
        </label>
        <details>
          <summary className="dm-muted" style={{ cursor: 'pointer', fontSize: 12 }}>Change the saved message</summary>
          <textarea className="form-input" rows={4} value={template} onChange={e => { setTemplate(e.target.value); setEdited(null); }} style={{ marginTop: 6 }} />
          <p className="dm-muted" style={{ fontSize: 12 }}>{'{{name}}'} is their first name, {'{{address}}'} the property and {'{{link}}'} its private client link.</p>
        </details>
        <p className="dm-muted" style={{ fontSize: 12 }}>Nothing is sent from here. Your phone's Messages app opens with this text, and you press send.</p>
      </div>
    </Modal>
  );
}

function LastNote({ person, onOpen }) {
  if (!person.last_note) return null;
  return (
    <button type="button" className="dm-last-note" onClick={onOpen} title="Open notes">
      <span>Note:</span> {person.last_note}
    </button>
  );
}

function NotesModal({ person, onClose, onSaved }) {
  const [notes, setNotes] = useState(null);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    dealMakerApi.history(person.id)
      .then(d => setNotes((d.activity || []).filter(a => a.type === 'note')))
      .catch(e => setError(e.message));
  }, [person.id]);

  async function save() {
    const note = text.trim();
    if (!note) return;
    setSaving(true); setError('');
    try {
      const r = await dealMakerApi.log({ type: 'note', person_id: person.id, note });
      setNotes(list => [r.activity, ...(list || [])]);
      setText('');
      onSaved?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={`Notes · ${person.name}`} size="md">
      <textarea className="form-input" rows={4} placeholder="Write a note…" value={text}
        onChange={e => setText(e.target.value)} style={{ width: '100%' }} autoFocus />
      <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '8px 0 16px' }}>
        <button className="btn btn-primary btn-sm" disabled={saving || !text.trim()} onClick={save}>{saving ? 'Saving…' : 'Save note'}</button>
      </div>
      {error && <p className="dm-error">{error}</p>}
      {!notes && !error && <p className="dm-muted">Loading…</p>}
      {notes && !notes.length && <p className="dm-muted">No notes yet.</p>}
      <ul className="dm-notes">
        {(notes || []).map(a => (
          <li key={a.id}>
            <time className="dm-muted">{new Date(a.created_at).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
            <p>{a.note}</p>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function HistoryModal({ person, onClose }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { dealMakerApi.history(person.id).then(d => setItems(d.activity)).catch(e => setError(e.message)); }, [person.id]);
  const label = { added: 'Added', linked: 'Linked', step: 'Step', call: 'Call', text: 'Text', note: 'Note', kept: 'Kept', edited: 'Edited', removed: 'Removed' };
  return (
    <Modal open onClose={onClose} title={`History · ${person.name}`} size="md">
      {error && <p className="dm-error">{error}</p>}
      {!items && !error && <p className="dm-muted">Loading…</p>}
      {items && !items.length && <p className="dm-muted">Nothing yet.</p>}
      <ul className="dm-history">
        {(items || []).map(a => (
          <li key={a.id}>
            <span className="dm-history-type">{label[a.type] || a.type}</span>
            <span className="dm-history-note">{a.note}</span>
            <time className="dm-muted">{new Date(a.created_at).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</time>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
