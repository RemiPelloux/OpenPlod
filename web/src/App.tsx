import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { Layout } from '@/components/Layout'
import { Loader2 } from "@/components/icons"
import { RuntimeGate } from '@/components/RuntimeGate'
import { PlaudAccountKeeper } from '@/components/PlaudAccountKeeper'
import { SharedAudioRouter } from '@/components/SharedAudioRouter'
import { t, useLocale } from '@/i18n'

const DevicesPage = lazy(() => import('@/pages/DevicesPage').then(module => ({ default: module.DevicesPage })))

const Dashboard = lazy(() => import('@/pages/Dashboard').then(module => ({ default: module.Dashboard })))
const RecordingDetail = lazy(() => import('@/pages/RecordingDetail').then(module => ({ default: module.RecordingDetail })))
const TranscriptsPage = lazy(() => import('@/pages/TranscriptsPage').then(module => ({ default: module.TranscriptsPage })))
const NotesPage = lazy(() => import('@/pages/NotesPage').then(module => ({ default: module.NotesPage })))
const AiPage = lazy(() => import('@/pages/AiPage').then(module => ({ default: module.AiPage })))
const AndroidPage = lazy(() => import('@/pages/AndroidPage').then(module => ({ default: module.AndroidPage })))
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then(module => ({ default: module.SettingsPage })))
const RecordingPage = lazy(() => import('@/pages/RecordingPage').then(module => ({ default: module.RecordingPage })))
const ImportPage = lazy(() => import('@/pages/ImportPage').then(module => ({ default: module.ImportPage })))
const DeveloperPage = lazy(() => import('@/pages/DeveloperPage').then(module => ({ default: module.DeveloperPage })))
const AutomationsPage = lazy(() => import('@/pages/AutomationsPage').then(module => ({ default: module.AutomationsPage })))

function PageFallback() {
  return (
    <div className="flex h-full items-center justify-center" role="status" aria-label={t('Loading page')}>
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
    </div>
  )
}

export default function App() {
  // Remount on a language change so every t() call re-renders in the new language.
  const locale = useLocale()
  return (
    <RuntimeGate>
      <BrowserRouter key={locale} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <SharedAudioRouter />
        <PlaudAccountKeeper />
        <Suspense fallback={<PageFallback />}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/devices" element={<DevicesPage />} />
              <Route path="/" element={<Dashboard />} />
              <Route path="/recordings" element={<Dashboard />} />
              <Route path="/import" element={<ImportPage />} />
              <Route path="/developer" element={<DeveloperPage />} />
              <Route path="/automations" element={<AutomationsPage />} />
              <Route path="/recording/:id" element={<RecordingDetail />} />
              <Route path="/record" element={<RecordingPage />} />
              <Route path="/transcripts" element={<TranscriptsPage />} />
              <Route path="/notes" element={<NotesPage />} />
              <Route path="/ai" element={<AiPage />} />
              <Route path="/android" element={<AndroidPage />} />
              <Route path="/transcripts/:id" element={<RecordingDetail backPath="/transcripts" />} />
              <Route path="/search" element={<Navigate to="/transcripts" replace />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
          </Routes>
        </Suspense>
      </BrowserRouter>
    </RuntimeGate>
  )
}
