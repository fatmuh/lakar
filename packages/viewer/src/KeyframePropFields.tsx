// The values of one keyframe step or one state look as small text fields: opacity, move, scale and rotation always, the other
// properties once they are set. An empty field takes its property away.
import type { KeyframeProps } from '@lakar/schema';
import { SelectEdit, TextEdit } from './AnimationFields';
import { formatNumber, parseNumber } from './designValues';
import { fieldsOf, withProp } from './keyframeFields';

const num = (v: number | undefined): string => (v === undefined ? '' : formatNumber(v));

export function KeyframePropFields({ props, what, disabled, write, onError, keep = false }: { props: KeyframeProps; /** Names the edit in the history: `keyframe`, `state`. */ what: string; disabled: boolean; write: (update: (current: KeyframeProps) => KeyframeProps, label: string) => void; onError: (message: string) => void; /** Save what is being typed when the fields go away (`useDraft`). */ keep?: boolean }) {
  const invalid = (message: string) => {
    onError(message);
    return false;
  };
  const propNumber = (text: string, label: string): number | null | undefined => {
    const t = text.trim();
    if (!t) return null;
    const n = parseNumber(t);
    if (n === undefined) onError(`${label} must be a number.`);
    return n;
  };

  /** Without `keep` a value that changed elsewhere starts the field over. */
  const keyOf = (name: string, value: unknown) => (keep ? name : `${name}:${String(value)}`);

  const translate = props.translate;
  const scale = props.scale;
  const sx = scale === undefined ? '' : Array.isArray(scale) ? num(scale[0]) : num(scale);
  const sy = scale === undefined ? '' : Array.isArray(scale) ? num(scale[1]) : num(scale);
  const rotateValue = props.rotate;
  const rot3d = typeof rotateValue === 'object' && rotateValue !== null ? rotateValue : undefined;
  const is3d = rot3d !== undefined;
  const rot2d = typeof rotateValue === 'number' ? rotateValue : undefined;
  return (
    <>
      <TextEdit
        keep={keep}
        key={keyOf('opacity', props.opacity)}
        label="Opacity %"
        value={props.opacity === undefined ? '' : formatNumber(props.opacity * 100)}
        placeholder="—"
        disabled={disabled}
        onCommit={(text) => {
          const t = text.trim();
          let opacity: number | undefined;
          if (t) {
            const n = parseNumber(t.replace(/%$/, ''), { min: 0, max: 100 });
            if (n === undefined) return invalid('Opacity must be between 0 and 100%.');
            opacity = n / 100;
          }
          write((current) => {
            const next = { ...current };
            if (opacity === undefined) delete next.opacity;
            else next.opacity = opacity;
            return next;
          }, `Change ${what} opacity`);
          return true;
        }}
      />
      {[0, 1].map((axis) => (
        <TextEdit
          keep={keep}
          key={keyOf(`translate:${axis}`, translate?.[axis as 0 | 1])}
          label={axis === 0 ? 'Move X' : 'Move Y'}
          value={translate?.[axis as 0 | 1] === undefined ? '' : num(translate[axis as 0 | 1])}
          placeholder="—"
          disabled={disabled}
          onCommit={(text) => {
            const parsed = propNumber(text, axis === 0 ? 'Move X' : 'Move Y');
            if (parsed === undefined) return false;
            write((current) => {
              const next = { ...current };
              const currentTranslate = current.translate;
              const cur: [number, number] = [currentTranslate?.[0] ?? 0, currentTranslate?.[1] ?? 0];
              if (parsed === null && (currentTranslate?.[axis === 0 ? 1 : 0] ?? 0) === 0) delete next.translate;
              else {
                cur[axis as 0 | 1] = parsed ?? 0;
                next.translate = cur;
              }
              return next;
            }, `Change ${what} translation`);
            return true;
          }}
        />
      ))}
      {[0, 1].map((axis) => (
        <TextEdit
          keep={keep}
          key={keyOf(`scale:${axis}`, Array.isArray(scale) ? scale[axis as 0 | 1] : scale)}
          label={axis === 0 ? 'Scale X' : 'Scale Y'}
          value={axis === 0 ? sx : sy}
          placeholder="—"
          disabled={disabled}
          onCommit={(text) => {
            const parsed = propNumber(text, axis === 0 ? 'Scale X' : 'Scale Y');
            if (parsed === undefined) return false;
            write((current) => {
              const next = { ...current };
              const currentScale = current.scale;
              const cur: [number, number] = [Array.isArray(currentScale) ? currentScale[0] : (currentScale ?? 1), Array.isArray(currentScale) ? currentScale[1] : (currentScale ?? 1)];
              if (parsed === null && (Array.isArray(currentScale) ? currentScale[axis === 0 ? 1 : 0] : (currentScale ?? 1)) === 1) delete next.scale;
              else {
                cur[axis as 0 | 1] = parsed ?? 1;
                next.scale = cur[0] === cur[1] ? cur[0] : cur;
              }
              return next;
            }, `Change ${what} scale`);
            return true;
          }}
        />
      ))}
      <SelectEdit
        label="Rotate"
        value={is3d ? '3d' : '2d'}
        disabled={disabled}
        options={[['2d', '2D'], ['3d', '3D']]}
        onPick={(v) => {
          write((current) => {
            const next = { ...current };
            const rotate = current.rotate;
            const angle = typeof rotate === 'number' ? rotate : rotate?.angle ?? 0;
            next.rotate = v === '3d' ? { x: 0, y: 0, z: 1, angle } : angle;
            return next;
          }, `Change ${what} rotation type`);
        }}
      />
      {!is3d && (
        <TextEdit
          keep={keep}
          key={keyOf('rotate', rot2d)}
          label="Angle °"
          value={rot2d === undefined ? '' : num(rot2d)}
          placeholder="—"
          disabled={disabled}
          onCommit={(text) => {
            const parsed = propNumber(text, 'Rotation angle');
            if (parsed === undefined) return false;
            write((current) => {
              const next = { ...current };
              if (parsed === null) delete next.rotate;
              else next.rotate = parsed;
              return next;
            }, `Change ${what} rotation`);
            return true;
          }}
        />
      )}
      {is3d && rot3d && (
        <>
          {(['x', 'y', 'z', 'angle'] as const).map((key) => (
            <TextEdit
              keep={keep}
              key={keyOf(`rot3:${key}`, rot3d[key])}
              label={key === 'angle' ? 'Angle °' : `Axis ${key.toUpperCase()}`}
              value={num(rot3d[key])}
              disabled={disabled}
              onCommit={(text) => {
                const parsed = propNumber(text, `Rotation ${key}`);
                if (parsed === undefined || parsed === null) return invalid(`Rotation ${key} must be a number.`);
                write((current) => ({ ...current, rotate: typeof current.rotate === 'object' && current.rotate !== null ? { ...current.rotate, [key]: parsed } : current.rotate }), `Change 3D ${what} rotation`);
                return true;
              }}
            />
          ))}
        </>
      )}
      {fieldsOf(props).flatMap((f) =>
        f.inputs.map((input) => (
          <TextEdit
            keep={keep}
            key={`${f.prop}:${input.label}`}
            label={input.label}
            value={input.read(props[f.prop]!)}
            mono={input.mono ?? false}
            disabled={disabled}
            onCommit={(text) => {
              // Clearing the field takes the property out of this step.
              if (!text.trim()) write((current) => withProp(current, f.prop, undefined), `Remove ${what} ${f.label.toLowerCase()}`);
              else {
                const next = input.write(props[f.prop]!, text);
                if (next === undefined) return invalid(input.hint);
                write((current) => withProp(current, f.prop, input.write(current[f.prop] ?? f.start, text) ?? next), `Change ${what} ${f.label.toLowerCase()}`);
              }
              return true;
            }}
          />
        )),
      )}
    </>
  );
}
