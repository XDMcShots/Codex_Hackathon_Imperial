"use client";

import { neutralTopicOptions } from "@/shared/contracts/neutral-topic";

import styles from "./private-case.module.css";

type Props = Readonly<{
  id: string;
  name?: string;
  editable: boolean;
  disabled?: boolean;
  value: string;
  onChange: (value: string) => void;
}>;

// Shows the six catalog topics directly while the topic can change, and the
// chosen topic as text once it is fixed. The submitted value is unchanged.
export function NeutralTopicPicker({
  id,
  name = id,
  editable,
  disabled = false,
  value,
  onChange,
}: Props) {
  const labelId = `${id}-label`;
  if (!editable) {
    return (
      <div className={styles.fixedTopic}>
        <p id={labelId} className={styles.fieldLabel}>
          Neutral topic
        </p>
        <p aria-labelledby={labelId}>{value}</p>
        <p className={styles.fieldHint}>
          The invitation set this topic. Your private notes stay editable.
        </p>
      </div>
    );
  }
  return (
    <div className={styles.topicField}>
      <p id={labelId} className={styles.fieldLabel}>
        Neutral topic
      </p>
      <div
        className={styles.topicChoices}
        role="radiogroup"
        aria-labelledby={labelId}
      >
        {neutralTopicOptions.map((topic) => (
          <label className={styles.topicChoice} key={topic}>
            <input
              type="radio"
              name={name}
              value={topic}
              checked={value === topic}
              disabled={disabled}
              onChange={() => onChange(topic)}
              required
            />
            <span>{topic}</span>
          </label>
        ))}
      </div>
      <p className={styles.fieldHint}>
        Your partner sees only this topic in the invitation. Keep names, quotes,
        blame, diagnoses and safety details in your private notes.
      </p>
    </div>
  );
}
