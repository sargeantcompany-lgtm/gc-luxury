import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { brandsApi, contactsApi, activityApi, workingListApi, doNotContactApi } from '../services/api';

const STAGES = ['New', 'Contacted', 'Warm', 'Meeting Booked', 'Listed'];
const STAGE_COLORS = {
  'New': '#64748b', 'Contacted': '#2563eb', 'Warm': '#f59e0b',
  'Meeting Booked': '#8b5cf6', 'Listed': '#10b981'
};

function formatDate(d) {
  if (!d) return '';
  const dt = new Date(d);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function activityIcon(type) {
  const map = {
    contact_created: '👤', stage_changed: '🔄', note_added: '📝', dnc_added: '🚫',
    dnc_removed: '✅', import: '📥', campaign_sent: '📧', sms_links_generated: '💬',
  };
  return map[type] || '📋';
}

function smsHref(phone) {
  return `sms:${String(phone || '').replace(/[^\d+]/g, '')}`;
}

function shortDay(day) {
  if (!day) return '';
  return new Date(`${day}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
}

// People who replied yes to an SMS, with the brief we have on the Working List.
function SaidYesCard() {
  const [replies, setReplies] = useState([]);
  const [showDone, setShowDone] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    workingListApi.replies(showDone).then((d) => setReplies(d.replies || [])).catch((e) => setError(e.message));
  }, [showDone]);

  async function setDone(reply, done) {
    try {
      await workingListApi.setReplyDone(reply.id, done);
      setReplies((list) => (showDone ? list.map((r) => (r.id === reply.id ? { ...r, done } : r)) : list.filter((r) => r.id !== reply.id)));
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <div className="card">
      <div className="card-header">
        <span className="card-title">Said yes to SMS ({replies.filter((r) => !r.done).length})</span>
        <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show done
        </label>
      </div>
      <div className="card-body" style={{ padding: '0 20px' }}>
        {error && <p style={{ color: 'var(--danger)' }}>{error}</p>}
        {!replies.length ? (
          <div className="empty-state" style={{ padding: '24px 0' }}>
            <p>No yes replies to follow up. Mark replies with the Yes button on the Working List.</p>
          </div>
        ) : (
          <div className="said-yes-list">
            {replies.map((r) => (
              <div key={r.id} className="said-yes-item" style={{ opacity: r.done ? 0.55 : 1 }}>
                <div className="said-yes-top">
                  <strong>{r.name}</strong>
                  <a href={smsHref(r.phone)}>{r.phone}</a>
                  {r.email && <a href={`mailto:${r.email}`}>{r.email}</a>}
                  <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setDone(r, !r.done)}>
                    {r.done ? 'Not done' : 'Done'}
                  </button>
                </div>
                <div className="said-yes-reply">Replied: “{r.reply}”</div>
                {r.details && <div className="said-yes-brief"><span>Brief:</span> {r.details}</div>}
                <div className="said-yes-meta">{[r.campaign || r.list_name, shortDay(r.replied_on)].filter(Boolean).join(' · ')}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Numbers that said no or STOP. Uploads and new contacts are checked against this list.
function DoNotContactCard({ numbers, reload }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState({ phone: '', name: '', reason: '' });
  const [message, setMessage] = useState('');

  async function add(e) {
    e.preventDefault();
    if (!form.phone.trim()) return;
    if (!window.confirm('Add this mobile to the do-not-contact list? It will be removed from every Working List list.')) return;
    try {
      const result = await doNotContactApi.add(form);
      setForm({ phone: '', name: '', reason: '' });
      setMessage(`Added. Removed ${result.removed} Working List ${result.removed === 1 ? 'entry' : 'entries'}.`);
      reload();
    } catch (err) {
      setMessage(err.message);
    }
  }

  async function remove(n) {
    if (!window.confirm(`Take ${n.name || n.phone} off the do-not-contact list? Only do this if they asked to hear from you again.`)) return;
    try {
      await doNotContactApi.remove(n.id);
      reload();
    } catch (err) {
      setMessage(err.message);
    }
  }

  const q = search.trim().toLowerCase();
  const digits = q.replace(/\D/g, '');
  const shown = numbers.filter((n) => !q
    || (n.name || '').toLowerCase().includes(q)
    || (n.reason || '').toLowerCase().includes(q)
    || (digits.length >= 3 && n.phone.replace(/\D/g, '').includes(digits)));

  return (
    <div className="card">
      <div className="card-header">
        <span className="card-title">Do-not-contact list ({numbers.length})</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      </div>
      {open && (
        <div className="card-body">
          <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
            Every Working List upload, new contact and contact upload is checked against these mobiles, and they can't be texted from the Working List.
          </p>
          <form onSubmit={add} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            <input className="form-input" style={{ flex: '1 1 140px' }} placeholder="Mobile" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <input className="form-input" style={{ flex: '1 1 140px' }} placeholder="Name (optional)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className="form-input" style={{ flex: '2 1 200px' }} placeholder="Reason, e.g. replied STOP" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            <button className="btn btn-primary btn-sm" type="submit">Add</button>
          </form>
          {message && <p style={{ fontSize: 13 }}>{message}</p>}
          <input className="form-input" style={{ width: '100%', marginBottom: 8 }} placeholder="Search name, mobile or reason" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Mobile</th><th>Reason</th><th>From</th><th></th></tr></thead>
              <tbody>
                {shown.map((n) => (
                  <tr key={n.id}>
                    <td>{n.name || '—'}</td>
                    <td>{n.phone}</td>
                    <td>{n.reason}</td>
                    <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{n.source}</td>
                    <td style={{ textAlign: 'right' }}><button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(n)}>Remove</button></td>
                  </tr>
                ))}
                {!shown.length && <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>Nobody found</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Dashboard() {
  const [brands, setBrands] = useState([]);
  const [stageCounts, setStageCounts] = useState({});
  const [totalContacts, setTotalContacts] = useState(0);
  const [totalDnc, setTotalDnc] = useState(0);
  const [recentActivity, setRecentActivity] = useState([]);
  const [dncNumbers, setDncNumbers] = useState([]);

  function loadDnc() {
    doNotContactApi.list().then((d) => setDncNumbers(d.numbers || [])).catch(() => {});
  }
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      try {
        const [brandsData, countsData, contactsData, dncData, actData] = await Promise.all([
          brandsApi.list(),
          contactsApi.pipelineCounts({}),
          contactsApi.list({ limit: 1 }),
          contactsApi.list({ limit: 1, dnc: 'true' }),
          activityApi.list({ limit: 8 }),
        ]);
        setBrands(brandsData);
        setStageCounts(countsData);
        setTotalContacts(contactsData.total || 0);
        setTotalDnc(dncData.total || 0);
        setRecentActivity(actData.items || []);
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    }
    load();
    loadDnc();
  }, []);

  if (loading) return (
    <div className="page-content" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ color: 'var(--text-muted)' }}>Loading dashboard...</div>
    </div>
  );

  const totalStageContacts = Object.values(stageCounts).reduce((a, b) => a + b, 0);

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Dashboard</h1>
        <div style={{ display: 'flex', gap: 8 }}>
          <Link to="/pipeline" className="btn btn-secondary btn-sm">Pipeline</Link>
          <Link to="/contacts" className="btn btn-primary btn-sm">Add Contact</Link>
        </div>
      </div>

      <div className="page-content">
        {/* Stat Cards */}
        <div className="grid-4 mb-4">
          <div className="stat-card">
            <div className="stat-value">{totalContacts.toLocaleString()}</div>
            <div className="stat-label">Total Contacts</div>
          </div>
          <div className="stat-card">
            <div className="stat-value" style={{ color: 'var(--success)' }}>{stageCounts['Listed'] || 0}</div>
            <div className="stat-label">Listed</div>
          </div>
          <div className="stat-card">
            <div className="stat-value" style={{ color: 'var(--warning)' }}>{stageCounts['Meeting Booked'] || 0}</div>
            <div className="stat-label">Meetings Booked</div>
          </div>
          <div className="stat-card">
            <div className="stat-value" style={{ color: 'var(--danger)' }}>{dncNumbers.length}</div>
            <div className="stat-label">Do Not Contact{totalDnc ? ` · ${totalDnc} contacts flagged` : ''}</div>
          </div>
        </div>

        <div className="grid-2 gap-4 mb-4" style={{ gridTemplateColumns: '1fr 1fr', gap: 20 }}>
          {/* Pipeline Overview */}
          <div className="card">
            <div className="card-header">
              <span className="card-title">Pipeline Overview</span>
              <Link to="/pipeline" style={{ fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>View Board →</Link>
            </div>
            <div className="card-body">
              {STAGES.map(stage => {
                const count = stageCounts[stage] || 0;
                const pct = totalStageContacts > 0 ? (count / totalStageContacts) * 100 : 0;
                return (
                  <div key={stage} style={{ marginBottom: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ fontSize: 13, fontWeight: 500 }}>{stage}</span>
                      <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>{count}</span>
                    </div>
                    <div style={{ height: 6, background: 'var(--bg)', borderRadius: 3, overflow: 'hidden' }}>
                      <div style={{ height: '100%', width: `${pct}%`, background: STAGE_COLORS[stage], borderRadius: 3, transition: 'width 0.5s' }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Brands */}
          <div className="card">
            <div className="card-header">
              <span className="card-title">Brands</span>
              <Link to="/settings" style={{ fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>Manage →</Link>
            </div>
            <div className="card-body">
              {brands.length === 0 ? (
                <div className="empty-state"><p>No brands configured</p></div>
              ) : (
                brands.map(brand => (
                  <div key={brand.id} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
                    <div style={{ width: 10, height: 10, borderRadius: '50%', background: brand.color, flexShrink: 0 }} />
                    <span style={{ fontSize: 14, fontWeight: 500, flex: 1 }}>{brand.name}</span>
                    <Link to={`/contacts?brand_id=${brand.id}`} style={{ fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>
                      View contacts →
                    </Link>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gap: 20, marginBottom: 20 }}>
          <SaidYesCard />
          <DoNotContactCard numbers={dncNumbers} reload={loadDnc} />
        </div>

        <div style={{ display: 'grid', gap: 20 }}>
          {/* Recent Activity */}
          <div className="card">
            <div className="card-header">
              <span className="card-title">Recent Activity</span>
              <Link to="/activity" style={{ fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>View all →</Link>
            </div>
            <div className="card-body" style={{ padding: '0 20px' }}>
              {recentActivity.length === 0 ? (
                <div className="empty-state" style={{ padding: '30px 0' }}><p>No activity yet</p></div>
              ) : (
                <div className="activity-list">
                  {recentActivity.map(item => (
                    <div key={item.id} className="activity-item">
                      <div className="activity-icon" style={{ background: 'var(--bg)', fontSize: 14 }}>
                        {activityIcon(item.type)}
                      </div>
                      <div className="activity-content">
                        <div className="activity-desc">{item.description}</div>
                        <div className="activity-meta">
                          {item.brand_name && <span style={{ color: item.brand_color }}>{item.brand_name} · </span>}
                          {formatDate(item.created_at)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
