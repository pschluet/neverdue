import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Combobox } from './Combobox';

const OPTIONS = [
  { value: 'aclibrary', label: 'Alameda County Library' },
  { value: 'palatinelibrary', label: 'Palatine Library District' },
  { value: 'palmer', label: 'Palmer Public Library' },
];

function Harness({
  onChange = () => undefined,
  disabled = false,
  initial = null,
}: {
  onChange?: (v: string) => void;
  disabled?: boolean;
  initial?: string | null;
}) {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <>
      <Combobox
        label="Library"
        value={value}
        options={OPTIONS}
        disabled={disabled}
        placeholder="Search"
        onChange={(v) => {
          setValue(v);
          onChange(v);
        }}
      />
      <button>Elsewhere</button>
    </>
  );
}

describe('Combobox', () => {
  it('filters as you type and picks with the keyboard', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole('combobox', { name: 'Library' });
    await userEvent.click(input);
    expect(screen.getAllByRole('option')).toHaveLength(3);

    await userEvent.type(input, 'palm');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    await userEvent.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledWith('palmer');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).toHaveValue('Palmer Public Library');
  });

  it('matches anywhere in the name and moves with the arrow keys', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole('combobox', { name: 'Library' });
    await userEvent.type(input, 'tine');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    await userEvent.clear(input);
    await userEvent.type(input, 'PAL');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledWith('palmer');
  });

  it('shows a message when nothing matches', async () => {
    render(<Harness />);
    await userEvent.type(screen.getByRole('combobox', { name: 'Library' }), 'zzz');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('No libraries match')).toBeInTheDocument();
  });

  it('restores the selected name on Escape and when tapping elsewhere', async () => {
    render(<Harness initial="aclibrary" />);
    const input = screen.getByRole('combobox', { name: 'Library' });
    expect(input).toHaveValue('Alameda County Library');
    await userEvent.click(input);
    await userEvent.type(input, 'xyz');
    await userEvent.keyboard('{Escape}');
    expect(input).toHaveValue('Alameda County Library');
    await userEvent.click(input);
    await userEvent.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).toHaveValue('Alameda County Library');
  });

  it('keeps what you type when the list was closed with Escape', async () => {
    render(<Harness />);
    const input = screen.getByRole('combobox', { name: 'Library' });
    await userEvent.click(input);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await userEvent.keyboard('pal');
    expect(input).toHaveValue('pal');
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('does not open when disabled', async () => {
    render(<Harness disabled initial="aclibrary" />);
    await userEvent.click(screen.getByRole('combobox', { name: 'Library' }));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
