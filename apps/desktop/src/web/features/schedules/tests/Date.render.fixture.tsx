import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { createLocalization } from '../../../../common/localization/engine'
import { resources } from '../../../localization/resources'
import '../../../styles.css'
import { Button, Dialog, DialogContent, DialogTitle, Form } from '../../../components/ui'
import { ScheduleDate } from '../Date'
import { Timing } from '../Timing'
import { newSchedule, schedulePayload, scheduleValid, type Schedule } from '../model'

function Fixture(): React.JSX.Element {
  const [value, setValue] = useState<Schedule>({
    ...newSchedule(),
    name: 'Date regression',
    prompt: 'Read only',
    frequency: 'once',
    once_date: '2024-02-29',
    time: '09:35',
    timezone: 'Asia/Shanghai',
  })
  const [disabled, setDisabled] = useState(false)
  const [saved, setSaved] = useState('')
  const update = (patch: Partial<Schedule>): void =>
    setValue((current) => ({ ...current, ...patch }))
  return (
    <Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Schedule date regression</DialogTitle>
        <Form
          onSubmit={(event) => {
            event.preventDefault()
            if (scheduleValid(value)) setSaved(JSON.stringify(schedulePayload(value)))
          }}
        >
          {value.frequency === 'once' && (
            <ScheduleDate
              value={value.once_date ?? ''}
              disabled={disabled}
              onChange={(once_date) => update({ once_date })}
            />
          )}
          <Timing value={value} disabled={disabled} onChange={update} />
          <Button disabled={disabled || !scheduleValid(value)} type="submit">
            Save fixture
          </Button>
        </Form>
        <Button
          onClick={() => update({ frequency: value.frequency === 'once' ? 'daily' : 'once' })}
        >
          Toggle frequency
        </Button>
        <Button onClick={() => setDisabled(!disabled)}>Toggle busy</Button>
        <output data-testid="saved">{saved}</output>
      </DialogContent>
    </Dialog>
  )
}
const localization = createLocalization('en', resources, { escapeValue: false })
createRoot(document.getElementById('root')!).render(
  <I18nextProvider i18n={localization}>
    <Fixture />
  </I18nextProvider>
)
