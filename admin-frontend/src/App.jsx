import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import AdminGate from './components/AdminGate';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import Contacts from './pages/Contacts';
import Pipeline from './pages/Pipeline';
import Campaigns from './pages/Campaigns';
import Templates from './pages/Templates';
import GcListings from './pages/GcListings';
import GcBlog from './pages/GcBlog';
import ListingChecklists from './pages/ListingChecklists';
import RayWhite from './pages/RayWhite';
import ActivityLog from './pages/ActivityLog';
import Settings from './pages/Settings';
import WorkingList from './pages/WorkingList';
import DealMaker from './pages/DealMaker';

export default function App() {
  return (
    <AdminGate>
      <BrowserRouter basename="/admin">
        <Routes>
          <Route path="/" element={<Layout />}>
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="contacts" element={<Contacts />} />
            <Route path="pipeline" element={<Pipeline />} />
            <Route path="deal-maker" element={<DealMaker />} />
            {/* Campaigns and Templates are switched off for now (pages kept in src/pages). */}
            <Route path="campaigns" element={<Navigate to="/dashboard" replace />} />
            <Route path="templates" element={<Navigate to="/dashboard" replace />} />
            <Route path="gc-listings" element={<GcListings />} />
            <Route path="gc-blog" element={<GcBlog />} />
            <Route path="working-list" element={<WorkingList />} />
            <Route path="listing-checklists" element={<ListingChecklists />} />
            <Route path="listing-checklists/:id" element={<ListingChecklists />} />
            <Route path="appraisals" element={<RayWhite key="appraisals" page="appraisals" />} />
            <Route path="offers" element={<RayWhite key="offers" page="offers" />} />
            <Route path="off-market" element={<RayWhite key="offmarket" page="offmarket" />} />
            <Route path="client-logins" element={<RayWhite key="clients" page="clients" />} />
            <Route path="activity" element={<ActivityLog />} />
            <Route path="settings" element={<Settings />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AdminGate>
  );
}
