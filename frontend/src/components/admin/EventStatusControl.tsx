import type { AdminEventRequest } from '../../data/eventApi';

type Props = {
  isEditing: boolean;
  value: AdminEventRequest['status'];
  onChange: (status: AdminEventRequest['status']) => void;
  inputClassName: string;
  labelClassName: string;
};

export default function EventStatusControl({
  isEditing,
  value,
  onChange,
  inputClassName,
  labelClassName,
}: Props) {
  if (!isEditing) return null;

  return (
    <label>
      <span className={labelClassName}>Event status</span>
      <select
        aria-label="Event status"
        className={inputClassName}
        value={value}
        onChange={event => onChange(event.target.value as AdminEventRequest['status'])}
      >
        <option value="published">Published</option>
        <option value="cancelled">Cancelled</option>
      </select>
    </label>
  );
}
