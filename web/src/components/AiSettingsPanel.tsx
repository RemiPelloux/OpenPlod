import { useCallback, useEffect, useState } from 'react'
import { aiSettingsApi, profilesApi, type AiSettings, type AiConfig, type SpeechProvider, type TextProvider, type ProcessingJob, type TranscriptionProfile, type MonthSpend, type LocalEndpointStatus } from '@/lib/ai-settings'
import { PROMPT_LIMIT, configOf, customEndpointIsLocal, formatUsd, jobStatusLabel, languageLabel, languagesFor } from '@/lib/transcription'
import { isNonChatModel, modelGuidance } from '@/lib/model-guidance'
import { t, tn } from '@/i18n'
import { PROFILES_CHANGED } from '@/components/TranscriptionProfilesPanel'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Save, RefreshCw, X, Loader2, Check } from '@/components/icons'

const speech: SpeechProvider[] = ['whisper', 'mistral', 'deepgram', 'openai', 'assemblyai', 'custom']
const text: TextProvider[] = ['mistral', 'openai', 'anthropic', 'gemini', 'ollama', 'custom']
const labels: Record<string, string> = { whisper: 'Whisper.cpp', mistral: 'Mistral', deepgram: 'Deepgram', openai: 'OpenAI', assemblyai: 'AssemblyAI', anthropic: 'Anthropic', ollama: 'Ollama', gemini: 'Gemini', custom: 'Custom endpoint' }
const providerName = (provider: string) => provider === 'custom' ? t('Custom endpoint') : labels[provider]
const tasks = ['analysis', 'document', 'chat'] as const
const selectClass = 'h-10 w-full min-w-0 rounded-md border bg-background px-3 text-sm'
const usdValue = (value: string) => value.trim() === '' ? null : Math.max(0, Number(value))

function tasksMatch(settings: AiSettings): boolean {
  return settings.analysisProvider === settings.documentProvider
    && settings.analysisProvider === settings.chatProvider
    && settings.analysisModel === settings.documentModel
    && settings.analysisModel === settings.chatModel
}

export function AiSettingsPanel() {
  const [settings, setSettings] = useState<AiSettings | null>(null)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [vocabulary, setVocabulary] = useState('')
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false)
  const [models, setModels] = useState<string[]>([]), [customModels, setCustomModels] = useState<string[]>([])
  const [jobs, setJobs] = useState<ProcessingJob[]>([])
  const [contexts, setContexts] = useState<Record<string, number | null>>({}), [spend, setSpend] = useState<MonthSpend | null>(null)
  const [localEndpoints, setLocalEndpoints] = useState<LocalEndpointStatus[]>([])
  const [scanningLocal, setScanningLocal] = useState(false)
  const [unifiedTextAi, setUnifiedTextAi] = useState(true)

  const detectLocalEndpoints = useCallback(async () => {
    setScanningLocal(true)
    try {
      const detected = await aiSettingsApi.localEndpoints()
      setLocalEndpoints(detected)
      const ollama = detected.find(item => item.provider === 'ollama' && item.reachable)
      if (ollama && ollama.models.length) setModels(ollama.models)
    } catch {
      /* discovery is best-effort */
    } finally {
      setScanningLocal(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    aiSettingsApi.get().then(value => {
      if (!active) return
      setSettings(value)
      setVocabulary(value.transcriptionVocabulary.join(', '))
      setUnifiedTextAi(tasksMatch(value))
      if (value.customBaseUrl) {
        aiSettingsApi.customModels(value.customBaseUrl).then(list => { if (active) setCustomModels(list) }).catch(() => {})
      }
    }).catch(e => { if (active) setError(e.message) })
    aiSettingsApi.spending().then(value => { if (active) setSpend(value) }).catch(() => {})
    void detectLocalEndpoints()
    return () => { active = false }
  }, [detectLocalEndpoints])

  const [profiles, setProfiles] = useState<TranscriptionProfile[]>([])
  useEffect(() => {
    const load = () => { profilesApi.list().then(value => setProfiles(value.profiles)).catch(() => setProfiles([])) }
    load(); window.addEventListener(PROFILES_CHANGED, load)
    return () => window.removeEventListener(PROFILES_CHANGED, load)
  }, [])

  const update = (patch: Partial<AiConfig>) => { setNotice(''); if (patch.transcriptionVocabulary) setVocabulary(patch.transcriptionVocabulary.join(', ')); setSettings(value => value ? { ...value, ...patch } : value) }
  const action = async (run: () => Promise<void>) => { setBusy(true); setError(''); setNotice(''); try { await run() } catch (e) { setError(e instanceof Error ? e.message : t('AI settings unavailable.')) } finally { setBusy(false) } }
  const save = () => action(async () => {
    if (!settings) return
    const config = configOf(settings)
    config.transcriptionVocabulary = vocabulary.split(',').map(value => value.trim()).filter(Boolean)
    await aiSettingsApi.save(config, keys); setKeys({}); setSettings(await aiSettingsApi.get()); setSpend(await aiSettingsApi.spending().catch(() => null)); setNotice(t('AI settings saved'))
  })

  // Context windows of the selected local models, so long transcripts are refused up front rather than truncated.
  const loadModels = () => action(async () => {
    const installed = await aiSettingsApi.models(); setModels(installed)
    const selected = settings ? [...new Set(tasks.filter(task => settings[`${task}Provider`] === 'ollama').map(task => settings[`${task}Model`]).filter(model => installed.includes(model)))] : []
    const found = await Promise.all(selected.map(async model => [model, (await aiSettingsApi.ollamaContext(model).catch(() => null))?.contextLength ?? null] as const))
    setContexts(Object.fromEntries(found))
  })

  const loadCustomModels = (baseUrl?: string) => action(async () => {
    const target = (baseUrl ?? settings?.customBaseUrl ?? '').trim()
    const list = await aiSettingsApi.customModels(target)
    setCustomModels(list)
    setNotice(tn(list.length, '{count} model loaded from endpoint', '{count} models loaded from endpoint'))
  })

  const applyLocalEndpoint = (endpoint: LocalEndpointStatus) => {
    const firstModel = endpoint.models.find(model => !isNonChatModel(model)) || endpoint.models[0] || ''
    if (endpoint.provider === 'ollama') {
      if (endpoint.models.length) setModels(endpoint.models)
      update({
        analysisProvider: 'ollama', analysisModel: firstModel, analysisFallback: [],
        documentProvider: 'ollama', documentModel: firstModel, documentFallback: [],
        chatProvider: 'ollama', chatModel: firstModel, chatFallback: [],
      })
    } else {
      setCustomModels(endpoint.models)
      update({
        customBaseUrl: endpoint.baseUrl,
        analysisProvider: 'custom', analysisModel: firstModel, analysisFallback: [],
        documentProvider: 'custom', documentModel: firstModel, documentFallback: [],
        chatProvider: 'custom', chatModel: firstModel, chatFallback: [],
      })
    }
    setUnifiedTextAi(true)
    setNotice(t('Selected {endpoint}. Save AI to apply.', { endpoint: endpoint.label }))
  }

  if (!settings) return <section className="border-t pt-5" aria-label={t('AI providers')}>{error ? <p role="alert">{error}</p> : <p role="status">{t('Loading AI settings...')}</p>}<Button variant="ghost" onClick={() => action(async () => setSettings(await aiSettingsApi.get()))}><RefreshCw />{t('Retry')}</Button></section>

  const local = settings.privacyMode === 'local-only', capability = settings.capabilities[settings.transcriptionEngine]
  const customLocal = customEndpointIsLocal(settings.customBaseUrl)
  const isLocalSpeech = (provider: SpeechProvider) => provider === 'whisper' || (provider === 'custom' && customLocal)
  const isLocalText = (provider: TextProvider) => provider === 'ollama' || (provider === 'custom' && customLocal)
  const textUsed = tasks.flatMap(task => [settings[`${task}Provider`], ...settings[`${task}Fallback`].map(entry => entry.provider)])
  const used = [...new Set([settings.transcriptionEngine, ...settings.transcriptionFallback, ...textUsed])].filter(provider => !['whisper', 'ollama'].includes(provider))
  const hasCloudProvider = used.some(provider => provider !== 'custom' || !customLocal)
  const languages = languagesFor(settings, settings.transcriptionEngine, settings.transcriptionModel)
  const languageOptions = languages.some(([code]) => code === settings.transcriptionLanguage) ? languages : [...languages, [settings.transcriptionLanguage, t('{language} (not documented for this model)', { language: languageLabel(settings.transcriptionLanguage) })] as [string, string]]
  const reachableLocal = localEndpoints.filter(item => item.reachable)

  const updateAllTextTasks = (patch: { provider?: TextProvider; model?: string; fallback?: TextProvider | '' }) => {
    const next: Partial<AiConfig> = {}
    for (const task of tasks) {
      if (patch.provider !== undefined) {
        next[`${task}Provider`] = patch.provider
        next[`${task}Model`] = ''
        next[`${task}Fallback`] = []
      }
      if (patch.model !== undefined) next[`${task}Model`] = patch.model
      if (patch.fallback !== undefined) next[`${task}Fallback`] = patch.fallback ? [{ provider: patch.fallback, model: '' }] : []
    }
    update(next)
  }

  const renderModelControl = (provider: TextProvider, model: string, onChange: (value: string) => void) => {
    const hint = modelGuidance(model)
    const hintNode = hint ? (
      <span className={`text-xs ${hint.suitability === 'unsuitable' ? 'text-destructive font-medium' : hint.suitability === 'caution' ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}`}>
        {hint.message}
      </span>
    ) : null
    if (provider === 'ollama') {
      return <>
        <select className={selectClass} value={model} onChange={e => onChange(e.target.value)}>
          <option value="">{t('Select installed model')}</option>
          {model && !models.includes(model) && <option value={model}>{model}</option>}
          {models.map(item => <option key={item} value={item}>{isNonChatModel(item) ? `${item} (${t('not for chat')})` : item}</option>)}
        </select>
        {hintNode}
      </>
    }
    if (provider === 'custom' && customModels.length > 0) {
      return <>
        <select className={selectClass} value={model} onChange={e => onChange(e.target.value)}>
          <option value="">{t('Select endpoint model')}</option>
          {model && !customModels.includes(model) && <option value={model}>{model}</option>}
          {customModels.map(item => <option key={item} value={item}>{isNonChatModel(item) ? `${item} (${t('not for chat')})` : item}</option>)}
        </select>
        {hintNode}
      </>
    }
    return <>
      <Input value={model} placeholder={provider === 'custom' ? t('Model name (required)') : t('{model} (default)', { model: settings.textCapabilities[provider]?.defaultModel ?? t('Provider') })} onChange={e => onChange(e.target.value)} />
      {hintNode}
    </>
  }

  return <section className="border-t pt-5 space-y-5" aria-label={t('AI providers')}>
    <div className="flex items-center justify-between gap-3"><h2 className="text-base font-semibold">{t('AI providers')}</h2><Button disabled={busy} onClick={save}>{busy ? <Loader2 className="animate-spin" /> : <Save />}{t('Save AI')}</Button></div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}{notice && <p role="status" className="text-sm">{notice}</p>}
    <label className="grid gap-2 text-sm">{t('Processing privacy')}<select className={selectClass} disabled={busy} value={settings.privacyMode} onChange={e => {
      if (e.target.value === 'local-only') {
        const keepCustom = customLocal && settings.customBaseUrl
        const nextTextProvider: TextProvider = keepCustom && settings.chatProvider === 'custom' ? 'custom' : 'ollama'
        const nextModel = nextTextProvider === 'custom' ? settings.chatModel : ''
        update({ privacyMode: 'local-only', transcriptionEngine: 'whisper', transcriptionModel: '', transcriptionDiarize: false, transcriptionVocabulary: [], transcriptionFallback: [], analysisProvider: nextTextProvider, analysisModel: nextModel, documentProvider: nextTextProvider, documentModel: nextModel, chatProvider: nextTextProvider, chatModel: nextModel, analysisFallback: [], documentFallback: [], chatFallback: [] })
      } else {
        update({ privacyMode: 'selected-providers' })
      }
    }}><option value="selected-providers">{t('Selected providers')}</option><option value="local-only">{t('Local only')}</option></select></label>

    <fieldset disabled={busy} className="space-y-4 border-t pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <legend className="text-sm font-semibold">{t('Text AI')}</legend>
        <Button type="button" size="sm" variant="outline" disabled={scanningLocal} onClick={() => void detectLocalEndpoints()}>
          {scanningLocal ? <Loader2 className="animate-spin" /> : <RefreshCw />}{t('Detect local servers')}
        </Button>
      </div>

      <div className="rounded-md border bg-muted/30 p-3 space-y-2">
        <p className="text-xs font-medium text-muted-foreground">{t('Detected local AI servers')}</p>
        {reachableLocal.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {reachableLocal.map(endpoint => {
              const isSelected = endpoint.provider === 'ollama'
                ? settings.chatProvider === 'ollama'
                : settings.chatProvider === 'custom' && settings.customBaseUrl === endpoint.baseUrl
              return (
                <div key={endpoint.id} className="flex items-center justify-between gap-2 rounded-md border bg-background px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-medium">
                      <span className="inline-block size-2 rounded-full bg-emerald-500" aria-hidden="true" />
                      <span className="truncate">{endpoint.label}</span>
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {endpoint.baseUrl} · {tn(endpoint.models.length, '{count} model', '{count} models')}
                    </p>
                  </div>
                  <Button type="button" size="sm" variant={isSelected ? 'secondary' : 'outline'} onClick={() => applyLocalEndpoint(endpoint)}>
                    {isSelected ? <Check /> : null}{isSelected ? t('Active') : t('Use')}
                  </Button>
                </div>
              )
            })}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            {scanningLocal ? t('Scanning local AI servers...') : t('No running local servers found on standard ports (LM Studio 1234, Ollama 11434, llama.cpp 8080, vLLM 8000).')}
          </p>
        )}
      </div>

      <details className="rounded-md border p-3 text-xs text-muted-foreground space-y-2">
        <summary className="cursor-pointer font-medium text-foreground">{t('Which model should I choose?')}</summary>
        <p><strong className="text-foreground">{t('Transcription (Speech-to-Text):')}</strong> {t('Converts audio recordings into text. Whisper.cpp runs 100% locally on your computer; cloud providers (Mistral, Deepgram, OpenAI, AssemblyAI) are faster for long meetings and offer speaker labels.')}</p>
        <p><strong className="text-foreground">{t('Text AI (Summaries, Documents, Chat):')}</strong> {t('Summarizes meetings, generates Markdown notes, and answers questions with source citations.')}</p>
        <p><strong className="text-foreground">{t('Recommended models:')}</strong> {t('General-purpose instruction/chat models (for example Qwen, Gemma, Llama, Mistral, Claude, or GPT). Locally, 7B+ models handle long transcripts much more reliably than 1B–4B models.')}</p>
        <p><strong className="text-foreground">{t('Not suitable:')}</strong> {t('Embedding models (embed, bge), rerankers (rerank), and OCR-only models cannot generate summaries or chat replies. Code-specialized models work, but general chat models usually write clearer summaries.')}</p>
      </details>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={unifiedTextAi}
          onChange={e => {
            const next = e.target.checked
            setUnifiedTextAi(next)
            if (next) {
              update({
                analysisProvider: settings.chatProvider, analysisModel: settings.chatModel, analysisFallback: settings.chatFallback,
                documentProvider: settings.chatProvider, documentModel: settings.chatModel, documentFallback: settings.chatFallback,
              })
            }
          }}
        />
        {t('Use the same model for summaries, documents, and chat')}
      </label>

      {unifiedTextAi ? (() => {
        const provider = settings.chatProvider, model = settings.chatModel, fallback = settings.chatFallback[0]?.provider ?? ''
        return <div className="grid items-start gap-3 sm:grid-cols-3">
          <label className="grid content-start gap-2 text-sm">{t('Provider')}<select className={selectClass} value={provider} onChange={e => updateAllTextTasks({ provider: e.target.value as TextProvider })}>{text.map(item => <option key={item} value={item} disabled={local && !isLocalText(item)}>{providerName(item)}</option>)}</select></label>
          <label className="grid content-start gap-2 text-sm">{t('Model')}{renderModelControl(provider, model, value => updateAllTextTasks({ model: value }))}
            {provider === 'ollama' && model in contexts && <span className="text-xs text-muted-foreground">{contexts[model] ? t('Context window: {tokens} tokens (roughly {size} KB of text). Longer transcripts are refused, never sent to a cloud provider.', { tokens: contexts[model]!, size: Math.round(contexts[model]! * 4 / 1000) }) : t('Ollama did not report a context window for this model.')}</span>}</label>
          <label className="grid content-start gap-2 text-sm">{t('Fallback')}<select className={selectClass} value={fallback} onChange={e => updateAllTextTasks({ fallback: e.target.value as TextProvider | '' })}><option value="">{t('None')}</option>{text.filter(item => item !== provider && !['ollama', 'custom'].includes(item)).map(item => <option key={item} value={item} disabled={local && !isLocalText(item)}>{labels[item]}</option>)}</select></label>
        </div>
      })() : tasks.map(task => {
        const provider = settings[`${task}Provider`], model = settings[`${task}Model`], fallback = settings[`${task}Fallback`][0]?.provider ?? ''
        return <div key={task} className="grid items-start gap-3 sm:grid-cols-3">
          <label className="grid content-start gap-2 text-sm">{task === 'analysis' ? t('Summaries') : task === 'document' ? t('Documents') : t('Chat')}<select className={selectClass} value={provider} onChange={e => update({ [`${task}Provider`]: e.target.value, [`${task}Model`]: '', [`${task}Fallback`]: [] })}>{text.map(item => <option key={item} value={item} disabled={local && !isLocalText(item)}>{providerName(item)}</option>)}</select></label>
          <label className="grid content-start gap-2 text-sm">{t('Model')}{renderModelControl(provider, model, value => update({ [`${task}Model`]: value }))}
            {provider === 'ollama' && model in contexts && <span className="text-xs text-muted-foreground">{contexts[model] ? t('Context window: {tokens} tokens (roughly {size} KB of text). Longer transcripts are refused, never sent to a cloud provider.', { tokens: contexts[model]!, size: Math.round(contexts[model]! * 4 / 1000) }) : t('Ollama did not report a context window for this model.')}</span>}</label>
          <label className="grid content-start gap-2 text-sm">{t('Fallback')}<select className={selectClass} value={fallback} onChange={e => update({ [`${task}Fallback`]: e.target.value ? [{ provider: e.target.value as TextProvider, model: '' }] : [] })}><option value="">{t('None')}</option>{text.filter(item => item !== provider && !['ollama', 'custom'].includes(item)).map(item => <option key={item} value={item} disabled={local && !isLocalText(item)}>{labels[item]}</option>)}</select></label>
        </div>
      })}

      <p className="text-xs text-muted-foreground">{t('A fallback is used only when the first provider fails, and only the one you choose here. The provider that answered is recorded with each result.')}</p>
      {[...textUsed].includes('custom') && <div className="space-y-2">
        <div className="flex items-end gap-2">
          <label className="grid flex-1 gap-2 text-sm">{t('Custom OpenAI-compatible endpoint')}<Input value={settings.customBaseUrl} placeholder="http://127.0.0.1:1234/v1" onChange={e => update({ customBaseUrl: e.target.value.trim() })} /></label>
          <Button type="button" variant="outline" disabled={!settings.customBaseUrl} onClick={() => void loadCustomModels()}><RefreshCw />{t('Load models')}</Button>
        </div>
        <span className="block text-xs text-muted-foreground">{customLocal ? t('Loopback endpoint: treated as local.') : t('Treated as a cloud provider. HTTPS is required (plain HTTP only on this computer); redirects are refused; JSON mode is not assumed.')}</span>
      </div>}
      {textUsed.includes('ollama') && <Button variant="outline" onClick={loadModels}><RefreshCw />{t('Load local models')}</Button>}
    </fieldset>

    <fieldset disabled={busy} className="grid min-w-0 gap-4 border-t pt-4 sm:grid-cols-2"><legend className="mb-3 text-sm font-semibold">{t('Transcription')}</legend>
      <label className="grid gap-2 text-sm">{t('Provider')}<select className={selectClass} value={settings.transcriptionEngine} onChange={e => update({ transcriptionEngine: e.target.value as SpeechProvider, transcriptionModel: '', transcriptionDiarize: false, transcriptionVocabulary: [], transcriptionFallback: [], ...(settings.capabilities[e.target.value as SpeechProvider].prompt ? {} : { transcriptionPrompt: '' }) })}>{speech.map(provider => <option key={provider} disabled={local && !isLocalSpeech(provider)} value={provider}>{providerName(provider)}</option>)}</select></label>
      <label className="grid gap-2 text-sm">{t('Model')}{settings.transcriptionEngine === 'custom' ? (
        customModels.length > 0 ? <select className={selectClass} value={settings.transcriptionModel} onChange={e => update({ transcriptionModel: e.target.value })}><option value="">{t('Select endpoint model')}</option>{settings.transcriptionModel && !customModels.includes(settings.transcriptionModel) && <option value={settings.transcriptionModel}>{settings.transcriptionModel}</option>}{customModels.map(model => <option key={model} value={model}>{model}</option>)}</select>
          : <Input value={settings.transcriptionModel} placeholder={t('Model name (required)')} onChange={e => update({ transcriptionModel: e.target.value })} />
      ) : <select className={selectClass} value={settings.transcriptionModel} onChange={e => update({ transcriptionModel: e.target.value })}><option value="">{t('{model} (default)', { model: capability.models[0] })}</option>{capability.models.map(model => <option key={model}>{model}</option>)}</select>}</label>
      {settings.transcriptionEngine === 'custom' && <div className="sm:col-span-2 space-y-2"><div className="flex items-end gap-2"><label className="grid flex-1 gap-2 text-sm">{t('Custom OpenAI-compatible endpoint')}<Input value={settings.customBaseUrl} placeholder="http://127.0.0.1:8000/v1" onChange={e => update({ customBaseUrl: e.target.value.trim() })} /></label><Button type="button" variant="outline" disabled={!settings.customBaseUrl} onClick={() => void loadCustomModels()}><RefreshCw />{t('Load models')}</Button></div><span className="block text-xs text-muted-foreground">{customLocal ? t('Loopback endpoint: treated as local.') : t('Treated as a cloud provider. HTTPS is required (plain HTTP only on this computer); redirects are refused; JSON mode is not assumed.')}</span></div>}
      <label className="grid gap-2 text-sm">{t('Language')}<select className={selectClass} value={settings.transcriptionLanguage} onChange={e => update({ transcriptionLanguage: e.target.value })}>{languageOptions.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>
      <details className="rounded-md border p-3 text-xs text-muted-foreground space-y-2">
        <summary className="cursor-pointer font-medium text-foreground">{t('Which model should I choose?')}</summary>
        <p><strong className="text-foreground">{t('Transcription (Speech-to-Text):')}</strong> {t('Converts audio recordings into text. Whisper.cpp runs 100% locally on your computer; cloud providers (Mistral, Deepgram, OpenAI, AssemblyAI) are faster for long meetings and offer speaker labels.')}</p>
        <p><strong className="text-foreground">{t('Text AI (Summaries, Documents, Chat):')}</strong> {t('Summarizes meetings, generates Markdown notes, and answers questions with source citations.')}</p>
        <p><strong className="text-foreground">{t('Recommended models:')}</strong> {t('General-purpose instruction/chat models (for example Qwen, Gemma, Llama, Mistral, Claude, or GPT). Locally, 7B+ models handle long transcripts much more reliably than 1B–4B models.')}</p>
        <p><strong className="text-foreground">{t('Not suitable:')}</strong> {t('Embedding models (embed, bge), rerankers (rerank), and OCR-only models cannot generate summaries or chat replies. Code-specialized models work, but general chat models usually write clearer summaries.')}</p>
      </details>

      <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!capability.diarization} checked={settings.transcriptionDiarize} onChange={e => update({ transcriptionDiarize: e.target.checked })} />{t('Speaker labels')}</label>
      <details className="sm:col-span-2 rounded-md border p-3">
        <summary className="cursor-pointer text-sm font-medium">{t('Advanced transcription options')}</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label className="grid gap-2 text-sm sm:col-span-2">{t('Vocabulary hints')}<Input disabled={!capability.vocabulary} value={vocabulary} onChange={e => { setVocabulary(e.target.value); setNotice('') }} /></label>
          <label className="grid gap-2 text-sm sm:col-span-2">{t('Default profile')}<select className={selectClass} value={settings.transcriptionProfile} onChange={e => update({ transcriptionProfile: e.target.value })}><option value="">{t('None')}</option>{profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}{settings.transcriptionProfile && !profiles.some(profile => profile.id === settings.transcriptionProfile) && <option value={settings.transcriptionProfile}>{t('Missing profile')}</option>}</select></label>
          <label className="grid gap-2 text-sm sm:col-span-2">{t('Context prompt')}<textarea className="min-h-20 w-full rounded-md border bg-background px-3 py-2 text-sm" disabled={!capability.prompt} maxLength={PROMPT_LIMIT} rows={3} value={capability.prompt ? settings.transcriptionPrompt : ''} placeholder={capability.prompt ? t('Describe your usual recordings: who speaks, the topic, names to spell.') : t('{provider} does not accept a context prompt.', { provider: capability.label })} onChange={e => update({ transcriptionPrompt: e.target.value })} /></label>
          <label className="grid gap-2 text-sm sm:col-span-2">{t('Fallback provider')}<select className={selectClass} value={settings.transcriptionFallback[0] || ''} onChange={e => update({ transcriptionFallback: e.target.value ? [e.target.value as SpeechProvider] : [] })}><option value="">{t('None')}</option>{speech.filter(provider => provider !== settings.transcriptionEngine).map(provider => <option key={provider} disabled={local && provider !== 'whisper'} value={provider}>{labels[provider]}</option>)}</select></label>
          <label className="grid gap-2 text-sm sm:col-span-2">{t('Split recordings longer than (minutes, 0 = only when a provider size limit requires it)')}<Input type="number" min={0} max={1440} step={1} value={settings.transcriptionChunkAboveMinutes} onChange={e => update({ transcriptionChunkAboveMinutes: Math.max(0, Math.min(1440, Math.round(Number(e.target.value) || 0))) })} /></label>
        </div>
      </details>
    </fieldset>

    <details className="border-t pt-4" open={hasCloudProvider}>
      <summary className="cursor-pointer text-sm font-semibold">{t('Cloud spending')}</summary>
      <fieldset disabled={busy} className="mt-3 grid min-w-0 gap-4 sm:grid-cols-2">
        <label className="grid gap-2 text-sm">{t('Monthly budget (USD)')}<Input type="number" min={0} step="0.01" value={settings.monthlyBudgetUsd ?? ''} placeholder={t('No budget')} onChange={e => update({ monthlyBudgetUsd: usdValue(e.target.value) })} /></label>
        <label className="grid gap-2 text-sm">{t('Ask before a job over (USD)')}<Input type="number" min={0} step="0.01" value={settings.confirmAboveUsd ?? ''} placeholder={t('Never ask')} onChange={e => update({ confirmAboveUsd: usdValue(e.target.value) })} /></label>
        <p className="text-xs text-muted-foreground sm:col-span-2">{spend ? `${t('Estimated this month ({month}, UTC): {amount}', { month: spend.month, amount: formatUsd(spend.estimatedUsd) })}${spend.unknownEntries ? tn(spend.unknownEntries, ', plus {count} job with unknown cost', ', plus {count} jobs with unknown cost') : ''}${spend.budgetUsd !== null ? t('; {remaining} of {budget} left', { remaining: formatUsd(spend.remainingUsd), budget: formatUsd(spend.budgetUsd) }) : ''}. ` : ''}{settings.pricing.label} {t('Prices as of {date}. Jobs over the budget or threshold need your confirmation; providers do not enforce this limit.', { date: settings.pricing.pricesAsOf })}</p>
      </fieldset>
    </details>

    {used.length > 0 && <fieldset disabled={busy} className="space-y-4 border-t pt-4"><legend className="text-sm font-semibold">{t('Credentials')}</legend>{used.map(provider => <div key={provider} className="flex items-end gap-2"><label className="grid flex-1 gap-2 text-sm">{provider === 'custom' ? t('{provider} API key (optional)', { provider: providerName(provider) }) : t('{provider} API key', { provider: labels[provider] })}<Input type="password" autoComplete="off" value={keys[`${provider}ApiKey`] || ''} placeholder={settings.credentials[`${provider}ApiKey`] ? t('Saved key') : t('Not configured')} onChange={e => setKeys(value => ({ ...value, [`${provider}ApiKey`]: e.target.value }))} /></label><Button variant="outline" disabled={Object.keys(keys).length > 0} onClick={() => action(async () => { await aiSettingsApi.check(provider); setNotice(t('{provider} connection verified', { provider: providerName(provider) })) })}>{t('Check')}</Button></div>)}</fieldset>}
    <details className="border-t pt-4"><summary className="cursor-pointer text-sm">{t('Processing jobs')}</summary><Button variant="ghost" className="my-2" onClick={() => action(async () => setJobs(await aiSettingsApi.jobs()))}><RefreshCw />{t('Refresh')}</Button><ul className="divide-y">{jobs.slice().reverse().map(job => <li key={job.id} className="flex items-center gap-2 py-3 text-sm"><div className="min-w-0 flex-1"><p className="truncate">{(job.provider ? providerName(job.provider) : '') || t('Processing')} / {jobStatusLabel(job.status)}{job.checkpoint?.progress ? ` / ${t('chunk {done} of {total}', { done: Math.min(job.checkpoint.progress.done + (job.status === 'running' ? 1 : 0), job.checkpoint.progress.total), total: job.checkpoint.progress.total })}` : ''}</p><p className="break-words text-xs text-muted-foreground">{job.error || job.checkpoint?.phase || job.recordingId}</p></div>{['running', 'pending'].includes(job.status) && <Button variant="ghost" size="icon" title={t('Cancel processing')} onClick={() => action(async () => { await aiSettingsApi.cancel(job.id); setJobs(await aiSettingsApi.jobs()) })}><X /></Button>}{(job.checkpoint?.remoteId || job.checkpoint?.inFlight === false) && ['failed', 'cancelled'].includes(job.status) && <Button variant="outline" onClick={() => action(async () => { await aiSettingsApi.resume(job.id); setJobs(await aiSettingsApi.jobs()) })}>{t('Resume')}</Button>}</li>)}</ul></details>
  </section>
}
