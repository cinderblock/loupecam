import { useId, useState, type ReactNode } from 'react'
import {
  Button,
  Disclosure,
  DisclosurePanel,
  Input,
  Label,
  ProgressBar as AriaProgressBar,
  Slider as AriaSlider,
  SliderThumb,
  SliderTrack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from 'react-aria-components'
import { formatLocalTime, formatUtcTime, type FormattedValue } from '../format'

/** Renders a numeric value with its SI prefix and base unit styled together (non-breaking). */
export function UnitValue({ value, className }: { value: FormattedValue; className?: string }) {
  return (
    <span className={className ? `unit-val mono ${className}` : 'unit-val mono'}>
      <span className="unit-num">{value.num}</span>
      <span className="unit">{value.unit}</span>
    </span>
  )
}

/** Local timestamp visible by default; one tap/click switches to UTC and back. */
export function Timestamp({ value, prefix, className }: { value: string | number; prefix?: string; className?: string }) {
  const [utc, setUtc] = useState(false)
  const localText = formatLocalTime(value)
  const utcText = formatUtcTime(value)
  return (
    <Button
      className={className ? `timestamp ${className}` : 'timestamp'}
      aria-pressed={utc}
      aria-label={utc ? `${prefix ? `${prefix} ` : ''}${utcText}. Press to show local time.` : `${prefix ? `${prefix} ` : ''}${localText} local time. Press to show UTC.`}
      onPress={() => setUtc((v) => !v)}
    >
      {prefix ? `${prefix} ` : ''}
      <span className="mono">{utc ? utcText : localText}</span>
      <span className="timestamp-tag">{utc ? 'local' : 'UTC'}</span>
    </Button>
  )
}

export function Section({
  title,
  summary,
  children,
  defaultOpen = true,
  right,
}: {
  title: string
  summary?: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  right?: ReactNode
}) {
  const [open, setOpen] = useState(() => {
    const v = localStorage.getItem(`section:${title}`)
    return v === null ? defaultOpen : v === '1'
  })
  const onExpandedChange = (next: boolean) => {
    localStorage.setItem(`section:${title}`, next ? '1' : '0')
    setOpen(next)
  }
  return (
    <Disclosure className="section" isExpanded={open} onExpandedChange={onExpandedChange}>
      <div className="section-head">
        <Button slot="trigger" className="section-toggle">
          <span className={open ? 'chevron open' : 'chevron'} aria-hidden="true">
            ▸
          </span>
          <h3>{title}</h3>
          {!open && summary && <span className="section-summary">{summary}</span>}
        </Button>
        {right && <div className="section-right">{right}</div>}
      </div>
      <DisclosurePanel className="section-panel">
        <div className="section-body">{children}</div>
      </DisclosurePanel>
    </Disclosure>
  )
}

interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  /** Logarithmic scale (min must be > 0). */
  log?: boolean
  disabled?: boolean
  format?: (v: number) => string
  /** Parse a user-entered string back into the slider's base unit. */
  parse?: (raw: string, current: number) => number | null
  hint?: string
  onChange: (v: number) => void
}

/**
 * Accessible custom slider (React Aria) with a unit-aware numeric readout.
 * While dragging, shows the local value so incoming server updates don't make it jump.
 */
export function Slider({ label, value, min, max, step = 0.01, log, disabled, format, parse, hint, onChange }: SliderProps) {
  const [drag, setDrag] = useState<number | null>(null)
  const toPos = (v: number) => {
    if (log) return Math.log(Math.max(min, v) / min) / Math.log(max / min)
    return (v - min) / (max - min)
  }
  const fromPos = (p: number) => {
    const v = log ? min * Math.pow(max / min, p) : min + p * (max - min)
    return log ? v : Math.round(v / step) * step
  }
  const shown = drag ?? value
  const fmt = format ?? ((v: number) => (Number.isInteger(step) ? v.toFixed(0) : v.toFixed(2)))
  const pos = Math.round(Math.min(1, Math.max(0, toPos(shown))) * 1000)

  return (
    <div className={disabled ? 'slider-wrap disabled' : 'slider-wrap'}>
      <div className="slider">
        <AriaSlider
          className="ra-slider"
          minValue={0}
          maxValue={1000}
          step={1}
          value={pos}
          isDisabled={disabled}
          aria-label={label}
          onChange={(p) => {
            const v = fromPos(p / 1000)
            setDrag(v)
            onChange(v)
          }}
          onChangeEnd={(p) => {
            const v = fromPos(p / 1000)
            setDrag(null)
            onChange(v)
          }}
        >
          <Label className="slider-label">{label}</Label>
          <SliderTrack className="ra-slider-track">
            {({ state }) => (
              <>
                <div className="ra-slider-fill" style={{ width: `${state.getThumbPercent(0) * 100}%` }} />
                <SliderThumb className="ra-slider-thumb" aria-label={label} aria-valuetext={fmt(shown)} />
              </>
            )}
          </SliderTrack>
        </AriaSlider>
        <NumericInput
          ariaLabel={`${label} value`}
          value={shown}
          format={fmt}
          parse={parse}
          disabled={disabled}
          onCommit={(v) => onChange(Math.min(max, Math.max(min, v)))}
        />
      </div>
      {hint && <p className="hint slider-hint">{hint}</p>}
    </div>
  )
}

function NumericInput({
  ariaLabel,
  value,
  format,
  parse,
  disabled,
  onCommit,
}: {
  ariaLabel: string
  value: number
  format: (v: number) => string
  parse?: (raw: string, current: number) => number | null
  disabled?: boolean
  onCommit: (v: number) => void
}) {
  const [text, setText] = useState<string | null>(null)
  const commit = (raw: string | null) => {
    if (raw === null) return
    const v = parse ? parse(raw, value) : Number.parseFloat(raw)
    if (v !== null && Number.isFinite(v)) onCommit(v)
    setText(null)
  }
  return (
    <TextField
      aria-label={ariaLabel}
      isDisabled={disabled}
      value={text ?? format(value)}
      onChange={setText}
      className="number-field"
    >
      <Input
        className="number mono"
        onFocus={(e) => {
          setText(format(value))
          e.currentTarget.select()
        }}
        onBlur={() => commit(text)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit(text)
            e.currentTarget.blur()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            setText(null)
            e.currentTarget.blur()
          }
        }}
      />
    </TextField>
  )
}

export function Toggle({
  label,
  checked,
  onChange,
  disabled,
  hint,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  hint?: string
}) {
  return (
    <div className="toggle-wrap">
      <Switch className="ra-switch" isSelected={checked} isDisabled={disabled} onChange={onChange}>
        <span className="ra-switch-track" aria-hidden="true">
          <span className="ra-switch-thumb" />
        </span>
        <span className="ra-switch-label">{label}</span>
      </Switch>
      {hint && <p className="hint toggle-hint">{hint}</p>}
    </div>
  )
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  disabled,
  ariaLabel,
}: {
  value: T
  options: [T, string][]
  onChange: (v: T) => void
  disabled?: boolean
  ariaLabel?: string
}) {
  return (
    <ToggleButtonGroup
      className="segmented"
      selectionMode="single"
      disallowEmptySelection
      isDisabled={disabled}
      aria-label={ariaLabel}
      selectedKeys={[String(value)]}
      onSelectionChange={(keys) => {
        const first = [...keys][0]
        const found = options.find(([v]) => String(v) === String(first))
        if (found) onChange(found[0])
      }}
    >
      {options.map(([v, text]) => (
        <ToggleButton key={String(v)} id={String(v)} className="seg-btn">
          {text}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  )
}

/** Inline chip picker for small option sets (replaces native `<select>`). */
export function ChipGroup<T extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled,
  hint,
}: {
  label: string
  value: T
  options: [T, string][]
  onChange: (v: T) => void
  disabled?: boolean
  hint?: string
}) {
  const labelId = useId()
  return (
    <div className={disabled ? 'chip-field disabled' : 'chip-field'}>
      <span id={labelId} className="field-label">
        {label}
      </span>
      <ToggleButtonGroup
        className="chip-group"
        selectionMode="single"
        disallowEmptySelection
        isDisabled={disabled}
        aria-labelledby={labelId}
        selectedKeys={[String(value)]}
        onSelectionChange={(keys) => {
          const first = [...keys][0]
          const found = options.find(([v]) => String(v) === String(first))
          if (found) onChange(found[0])
        }}
      >
        {options.map(([v, text]) => (
          <ToggleButton key={String(v)} id={String(v)} className="chip-btn">
            {text}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {hint && <p className="hint">{hint}</p>}
    </div>
  )
}

/** Temporary alias while panels migrate from Select to ChipGroup / Segmented. */
export const Select = ChipGroup

export function TextInput({
  label,
  ariaLabel,
  value,
  onChange,
  type = 'text',
  placeholder,
  autoComplete,
  autoFocus,
  disabled,
  hint,
  className,
}: {
  label?: string
  ariaLabel?: string
  value: string
  onChange: (v: string) => void
  type?: 'text' | 'password' | 'url' | 'number'
  placeholder?: string
  autoComplete?: string
  autoFocus?: boolean
  disabled?: boolean
  hint?: ReactNode
  className?: string
}) {
  return (
    <TextField
      className={className ? `ra-textfield ${className}` : 'ra-textfield'}
      value={value}
      onChange={onChange}
      type={type}
      isDisabled={disabled}
      aria-label={!label ? (ariaLabel ?? placeholder) : undefined}
    >
      {label && <Label className="field-label">{label}</Label>}
      <Input className="ra-input" placeholder={placeholder} autoComplete={autoComplete} autoFocus={autoFocus} />
      {hint && <span className="hint">{hint}</span>}
    </TextField>
  )
}

export function ProgressBar({ label, detail, value }: { label: string; detail?: string; value: number }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100)
  return (
    <AriaProgressBar className="ra-progress" value={pct} aria-label={label}>
      <div className="ra-progress-head">
        <span>{detail ? `${label}: ${detail}` : label}</span>
        <span className="muted mono">{pct}%</span>
      </div>
      <div className="ra-progress-track">
        <div className="ra-progress-fill" style={{ width: `${pct}%` }} />
      </div>
    </AriaProgressBar>
  )
}

/**
 * A button that asks before acting: the first click swaps it for the question and
 * Yes / Cancel, inline in the page (never a browser dialog).
 */
export function ConfirmButton({
  children,
  question,
  yes = 'Yes',
  onConfirm,
  className,
  ariaLabel,
  disabled,
}: {
  children: ReactNode
  question: string
  yes?: string
  onConfirm: () => void
  className?: string
  ariaLabel?: string
  disabled?: boolean
}) {
  const [asking, setAsking] = useState(false)
  if (!asking) {
    return (
      <Button type="button" className={className ? `ra-btn ${className}` : 'ra-btn'} aria-label={ariaLabel} isDisabled={disabled} onPress={() => setAsking(true)}>
        {children}
      </Button>
    )
  }
  return (
    <span
      className="confirm"
      role="group"
      aria-label={question}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          setAsking(false)
        }
      }}
    >
      <span className="confirm-q">{question}</span>
      <Button
        type="button"
        className="ra-btn danger"
        onPress={() => {
          setAsking(false)
          onConfirm()
        }}
      >
        {yes}
      </Button>
      <Button type="button" className="ra-btn" autoFocus onPress={() => setAsking(false)}>
        Cancel
      </Button>
    </span>
  )
}
