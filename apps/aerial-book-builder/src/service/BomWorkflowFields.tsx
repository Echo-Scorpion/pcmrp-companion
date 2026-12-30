export function ReviewFields({
  reason,
  date,
  onReason,
  onDate,
  disabled,
}: {
  reason: string;
  date: string;
  onReason: (value: string) => void;
  onDate: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="bom-workflow-fields">
      <label>
        Reason for change
        <input
          disabled={disabled}
          value={reason}
          maxLength={2000}
          onChange={(e) => onReason(e.target.value)}
        />
      </label>
      <label>
        Effective date
        <input
          disabled={disabled}
          type="date"
          value={date}
          onChange={(e) => onDate(e.target.value)}
        />
      </label>
    </div>
  );
}
export function ErrorLine({ error }: { error: string }) {
  return error ? (
    <p className="bom-message bom-error" role="alert">
      {error}
    </p>
  ) : null;
}
