import axios from 'axios';

const ADMIN_KEY_STORAGE = 'crm_admin_key';

const api = axios.create({
  baseURL: '/api',
  timeout: 30000,
});

api.interceptors.request.use((config) => {
  const key = localStorage.getItem(ADMIN_KEY_STORAGE);
  if (key) config.headers['x-admin-key'] = key;
  return config;
});

api.interceptors.response.use(
  res => res.data,
  err => {
    // A saved password that no longer works (e.g. it was changed on the
    // server): forget it and go back to the password screen.
    if (err.response?.status === 401 && !err.config?.skipAuthReset && getAdminKey()) {
      clearAdminKey();
      window.location.reload();
    }
    const msg = err.response?.data?.error || err.message || 'Request failed';
    return Promise.reject(new Error(msg));
  }
);

// The Ray White pages (/adam/admin) have their own login, set to the same
// password as the CRM. Logging into one logs into both.
export async function adamLogin(password) {
  const me = await fetch('/adam/api/admin/me').then(r => r.json()).catch(() => ({}));
  if (me.admin) return true;
  const res = await fetch('/adam/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  }).catch(() => null);
  return !!res?.ok;
}

export function adamLogout() {
  return fetch('/adam/api/admin/logout', { method: 'POST' }).catch(() => {});
}

export function getAdminKey() {
  return localStorage.getItem(ADMIN_KEY_STORAGE) || '';
}

export function setAdminKey(key) {
  localStorage.setItem(ADMIN_KEY_STORAGE, key);
}

export function clearAdminKey() {
  localStorage.removeItem(ADMIN_KEY_STORAGE);
}

// ── Brands ──────────────────────────────────────────────────────
export const brandsApi = {
  list: () => api.get('/brands'),
  get: (id) => api.get(`/brands/${id}`),
  create: (data) => api.post('/brands', data),
  update: (id, data) => api.put(`/brands/${id}`, data),
  delete: (id) => api.delete(`/brands/${id}`),
  stats: (id) => api.get(`/brands/${id}/stats`),
};

// ── Contacts ─────────────────────────────────────────────────────
export const contactsApi = {
  list: (params) => api.get('/contacts', { params }),
  get: (id) => api.get(`/contacts/${id}`),
  create: (data) => api.post('/contacts', data),
  update: (id, data) => api.put(`/contacts/${id}`, data),
  delete: (id) => api.delete(`/contacts/${id}`),
  bulkDelete: (ids) => api.post('/contacts/bulk-delete', { ids }),
  bulkStage: (ids, stage) => api.post('/contacts/bulk-stage', { ids, stage }),
  updateStage: (id, stage) => api.patch(`/contacts/${id}/stage`, { stage }),
  pipelineCounts: (params) => api.get('/contacts/pipeline-counts', { params }),
  export: (params) => {
    const query = new URLSearchParams(params).toString();
    window.location.href = `/api/contacts/export?${query}`;
  },
  import: (formData) => api.post('/contacts/import', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 120000,
  }),
  // Notes
  getNotes: (id) => api.get(`/contacts/${id}/notes`),
  addNote: (id, data) => api.post(`/contacts/${id}/notes`, data),
  deleteNote: (id, noteId) => api.delete(`/contacts/${id}/notes/${noteId}`),
  // DNC
  addDnc: (id, reason) => api.post(`/contacts/${id}/dnc`, { reason }),
  removeDnc: (id) => api.delete(`/contacts/${id}/dnc`),
  // Buyer / seller tag
  setType: (id, data) => api.patch(`/contacts/${id}/type`, data),
};

// ── Campaigns ────────────────────────────────────────────────────
export const campaignsApi = {
  list: (params) => api.get('/campaigns', { params }),
  get: (id) => api.get(`/campaigns/${id}`),
  create: (data) => api.post('/campaigns', data),
  update: (id, data) => api.put(`/campaigns/${id}`, data),
  delete: (id) => api.delete(`/campaigns/${id}`),
  preview: (id) => api.post(`/campaigns/${id}/preview`),
  send: (id) => api.post(`/campaigns/${id}/send`),
  smsLinks: (id) => api.post(`/campaigns/${id}/sms-links`),
  results: (id) => api.get(`/campaigns/${id}/results`),
};

// ── Templates ────────────────────────────────────────────────────
export const templatesApi = {
  list: (params) => api.get('/templates', { params }),
  get: (id) => api.get(`/templates/${id}`),
  create: (data) => api.post('/templates', data),
  update: (id, data) => api.put(`/templates/${id}`, data),
  delete: (id) => api.delete(`/templates/${id}`),
};

// ── GC Luxury Listings ───────────────────────────────────────────
export const gcListingsApi = {
  list: (params) => api.get('/gc-listings', { params }),
  get: (id) => api.get(`/gc-listings/${id}`),
  create: (data) => api.post('/gc-listings', data),
  update: (id, data) => api.put(`/gc-listings/${id}`, data),
  delete: (id) => api.delete(`/gc-listings/${id}`),
};

// ── GC Luxury Blog ───────────────────────────────────────────────
export const gcBlogApi = {
  list: () => api.get('/gc-blog/all'),
  create: (data) => api.post('/gc-blog', data),
  update: (id, data) => api.put(`/gc-blog/${id}`, data),
  delete: (id) => api.delete(`/gc-blog/${id}`),
};

// ── GC Luxury Working List ──────────────────────────────────────
export const workingListApi = {
  lists: () => api.get('/working-list/lists'),
  groups: (listName) => api.get('/working-list/groups', { params: { listName } }),
  people: (params) => api.get('/working-list/people', { params }),
  importContacts: (file, listName) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('listName', listName);
    return api.post('/working-list/import', formData);
  },
  create: (data) => api.post('/working-list/people', data),
  update: (id, data) => api.put(`/working-list/people/${id}`, data),
  delete: (id) => api.delete(`/working-list/people/${id}`),
  template: (date) => api.get('/working-list/template', { params: { date } }),
  saveTemplate: (data) => api.put('/working-list/template', data),
  summerAuctionLink: () => api.get('/working-list/summer-auction-link'),
  rotateSummerAuctionLink: () => api.post('/working-list/summer-auction-link/rotate'),
  logSend: (id, message) => api.post(`/working-list/people/${id}/send`, { message }),
  markReply: (id, outcome, reply) => api.post(`/working-list/people/${id}/reply`, { outcome, reply }),
  replies: (all = false) => api.get('/working-list/replies', { params: all ? { all: 'true' } : {} }),
  setReplyDone: (id, done) => api.put(`/working-list/replies/${id}`, { done }),
};

// ── Do-not-contact list ─────────────────────────────────────────
// Phone numbers only go in request bodies, never in URLs.
export const doNotContactApi = {
  list: () => api.get('/do-not-contact'),
  add: (data) => api.post('/do-not-contact', data),
  remove: (id) => api.delete(`/do-not-contact/${id}`),
};

// ── Deal Maker ──────────────────────────────────────────────────
// Phone numbers and notes only ever go in request bodies, never in URLs.
export const dealMakerApi = {
  load: () => api.get('/deal-maker'),
  refs: () => api.get('/deal-maker/refs'),
  search: (q) => api.post('/deal-maker/search', { q }),
  lookup: (source, ref) => api.post('/deal-maker/lookup', { source, ref }),
  add: (data) => api.post('/deal-maker/people', data),
  updatePerson: (id, data) => api.patch(`/deal-maker/people/${id}`, data),
  link: (buyerId, listingRef) => api.post('/deal-maker/matches', { buyer_id: buyerId, listing_ref: listingRef }),
  setStep: (id, data) => api.patch(`/deal-maker/matches/${id}`, data),
  log: (data) => api.post('/deal-maker/activity', data),
  history: (id) => api.get(`/deal-maker/people/${id}/activity`),
  setAuthority: (listingRef, authority) => api.put('/deal-maker/listings/authority', { listing_ref: listingRef, authority }),
};

// ── Listing Checklists ───────────────────────────────────────────
export const listingChecklistsApi = {
  list: () => api.get('/listing-checklists'),
  create: (data) => api.post('/listing-checklists', data),
  update: (id, data) => api.put(`/listing-checklists/${id}`, data),
  delete: (id) => api.delete(`/listing-checklists/${id}`),
};

// ── Activity ─────────────────────────────────────────────────────
export const activityApi = {
  list: (params) => api.get('/activity', { params }),
  types: () => api.get('/activity/types'),
  log: (data) => api.post('/activity', data),
};

// ── Settings ─────────────────────────────────────────────────────
export const settingsApi = {
  getSmtp: (brandId) => api.get(`/settings/smtp/${brandId}`),
  getAllSmtp: () => api.get('/settings/smtp'),
  saveSmtp: (data) => api.post('/settings/smtp', data),
  testSmtp: (brandId, toEmail) => api.post('/settings/smtp/test', { brand_id: brandId, to_email: toEmail }),
  deleteSmtp: (brandId) => api.delete(`/settings/smtp/${brandId}`),
};

export default api;
