import { Button, Input, Label } from '@studiq/ui';
import type { Ref } from 'react';

interface PresetNumberFieldProps {
  id: string;
  label: string;
  hint: string;
  /** The text shown, as an alert, while `parsed` is `null`. */
  error: string;
  value: string;
  onChange: (value: string) => void;
  /** `value` as a number, or `null` when it is not a valid count. */
  parsed: number | null;
  presets: readonly number[];
  presetLabel: (count: number) => string;
  /** The text of the button that sets 0. */
  zeroLabel: string;
  inputRef?: Ref<HTMLInputElement>;
}

/** A count field with quick-pick buttons: a number input, its hint, its error and the presets. */
export function PresetNumberField({
  id,
  label,
  hint,
  error,
  value,
  onChange,
  parsed,
  presets,
  presetLabel,
  zeroLabel,
  inputRef,
}: PresetNumberFieldProps) {
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={id}>{label}</Label>
        <Input
          id={id}
          ref={inputRef}
          inputMode="numeric"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={parsed === null}
          aria-describedby={parsed === null ? `${id}-hint ${id}-error` : `${id}-hint`}
          className="max-w-32"
        />
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
        {parsed === null && (
          <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {presets.map((preset) => (
          <Button
            key={preset}
            type="button"
            variant="outline"
            size="sm"
            aria-label={presetLabel(preset)}
            aria-pressed={parsed === preset}
            onClick={() => onChange(String(preset))}
          >
            {preset}
          </Button>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={parsed === 0}
          onClick={() => onChange('0')}
        >
          {zeroLabel}
        </Button>
      </div>
    </div>
  );
}
