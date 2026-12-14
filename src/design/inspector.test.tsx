import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import {
  type CountUnit,
  CountedField,
  InspectorEmpty,
  InspectorNotice,
  measure,
  StatusPill,
} from './inspector';

describe('InspectorNotice', () => {
  it('is a group named by its title, with only the words inside the alert', () => {
    render(
      <InspectorNotice
        tone="danger"
        alert
        title="Missions aren’t available right now"
        action={<button type="button">Try again</button>}
        details={<button type="button">Technical details</button>}
      >
        Check that Coven is running, then choose Try again.
      </InspectorNotice>,
    );

    const group = screen.getByRole('group', { name: 'Missions aren’t available right now' });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Check that Coven is running');
    expect(group).toContainElement(alert);
    // Changing the action or opening the details must not re-read the alert.
    expect(alert).not.toContainElement(screen.getByRole('button', { name: 'Try again' }));
    expect(alert).not.toContainElement(screen.getByRole('button', { name: 'Technical details' }));
  });

  it('announces nothing unless asked to', () => {
    render(<InspectorNotice title="Read-only missions aren’t available" />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('InspectorEmpty', () => {
  it('shows a title, one sentence and an optional action', () => {
    render(
      <InspectorEmpty title="No results" action={<button type="button">Clear all</button>}>
        Try other words.
      </InspectorEmpty>,
    );
    expect(screen.getByText('No results')).toBeInTheDocument();
    expect(screen.getByText('Try other words.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeInTheDocument();
  });
});

describe('StatusPill', () => {
  it('carries its meaning in words, with the dot hidden from assistive tech', () => {
    const { container } = render(<StatusPill tone="active">Running</StatusPill>);
    expect(screen.getByText('Running')).toHaveClass('fr-pill', 'fr-pill--active');
    expect(container.querySelector('.fr-pill-dot')).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('measure', () => {
  it('counts characters people see, or UTF-8 bytes', () => {
    expect(measure('café 🪄', 'characters')).toBe(6);
    expect(measure('café 🪄', 'bytes')).toBe(10);
  });
});

function Field({
  initial,
  limit,
  unit = 'characters',
}: {
  initial: string;
  limit: number;
  unit?: CountUnit;
}) {
  const [value, setValue] = useState(initial);
  return (
    <CountedField
      id="title"
      label="Title"
      value={value}
      onChange={setValue}
      limit={limit}
      unit={unit}
    />
  );
}

describe('CountedField', () => {
  it('keeps the counter out of the way until the value nears the limit', () => {
    render(<Field initial="short" limit={200} />);
    const input = screen.getByLabelText('Title');
    expect(screen.queryByText(/of 200/)).toBeNull();
    expect(input).not.toHaveAttribute('aria-describedby');

    fireEvent.change(input, { target: { value: 'x'.repeat(185) } });
    const count = screen.getByText('185 of 200');
    expect(count).toHaveClass('fr-counted-count--near');
    expect(input).toHaveAccessibleDescription('185 of 200');
  });

  it('says how far over the limit the value is and marks the field invalid', () => {
    render(<Field initial={'x'.repeat(203)} limit={200} />);
    expect(screen.getByLabelText('Title')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('3 over the 200 limit')).toHaveClass('fr-counted-count--over');
  });

  it('shows byte limits in KB', () => {
    render(<Field initial={'x'.repeat(30 * 1024)} limit={32 * 1024} unit="bytes" />);
    expect(screen.getByText('30 KB of 32 KB')).toBeInTheDocument();
  });
});
