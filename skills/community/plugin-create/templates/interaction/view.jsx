import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

const copy = {
  en: {
    loading: 'Waiting for item data…',
    invalid: 'The item data is invalid.',
    include: 'Include item',
    save: 'Save draft',
    saving: 'Saving…',
    saved: 'Draft saved.',
    failed: 'Could not save draft.',
    apply: 'Confirm selection',
    included: 'Included',
    excluded: 'Excluded',
    missing: 'The confirmed selection is unavailable.',
    closed: 'This request is no longer editable.',
  },
  zh: {
    loading: '等待条目数据…',
    invalid: '条目数据无效。',
    include: '纳入条目',
    save: '保存草稿',
    saving: '保存中…',
    saved: '草稿已保存。',
    failed: '草稿保存失败。',
    apply: '确认选择',
    included: '已纳入',
    excluded: '未纳入',
    missing: '无法读取已确认的选择。',
    closed: '该请求已不可编辑。',
  },
}

function selection(value) {
  return typeof value?.selected === 'boolean' ? value.selected : undefined
}

function item(value) {
  return typeof value?.id === 'string' &&
    value.id.length > 0 &&
    typeof value.label === 'string' &&
    value.label.length > 0 &&
    selection(value) !== undefined
    ? value
    : null
}

function Editor({ data, draft, status, labels }) {
  const [selected, setSelected] = useState(() => selection(draft) ?? data.selected)
  const [saveState, setSaveState] = useState('idle')

  async function save() {
    setSaveState('saving')
    try {
      await window.plugin.save({ selected })
      setSaveState('saved')
    } catch {
      setSaveState('failed')
    }
  }

  if (status === 'resolved') {
    const confirmed = selection(draft)
    if (confirmed === undefined) return <p role="alert">{labels.missing}</p>
    return <p>{data.label} · {confirmed ? labels.included : labels.excluded}</p>
  }
  if (status !== 'pending') return <p role="status">{labels.closed}</p>

  return (
    <fieldset disabled={saveState === 'saving'}>
      <legend>{data.label}</legend>
      <label>
        <input
          type="checkbox"
          checked={selected}
          onChange={(event) => {
            setSelected(event.currentTarget.checked)
            setSaveState('idle')
          }}
        />
        {labels.include}
      </label>
      <p role="status">{labels[saveState] ?? ''}</p>
      <button type="button" onClick={save}>{labels.save}</button>
      {' '}
      <button type="button" onClick={() => window.plugin.submit('apply', { selected })}>
        {labels.apply}
      </button>
    </fieldset>
  )
}

function App() {
  const [host, setHost] = useState(null)
  useEffect(() => window.plugin.onState(setHost), [])
  useEffect(() => {
    document.documentElement.lang = host?.language || 'en'
    document.documentElement.style.colorScheme = host?.theme === 'dark' ? 'dark' : 'light'
  }, [host?.language, host?.theme])

  const labels = host?.language?.startsWith('zh') ? copy.zh : copy.en
  if (!host) return <p role="status">{labels.loading}</p>
  const data = item(host.data)
  if (!data) return <p role="alert">{labels.invalid}</p>
  return <Editor key={data.id} data={data} draft={host.draft} status={host.status} labels={labels} />
}

createRoot(document.getElementById('root')).render(<App />)
