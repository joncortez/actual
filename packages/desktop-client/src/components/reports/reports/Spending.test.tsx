import { MemoryRouter, Route, Routes } from 'react-router';

import type {
  SpendingEntity,
  SpendingWidget,
} from '@actual-app/core/types/models';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { createSpendingSpreadsheet } from '#components/reports/spreadsheets/spending-spreadsheet';
import { TestProviders } from '#mocks';

import { Spending } from './Spending';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  createSpendingSpreadsheet: vi.fn<typeof createSpendingSpreadsheet>(
    () => async () => undefined,
  ),
  mutate: vi.fn(),
  widget: undefined as SpendingWidget | undefined,
}));

vi.mock(
  '@actual-app/core/platform/client/connection',
  async importOriginal => ({
    ...(await importOriginal()),
    send: mocks.send,
  }),
);

vi.mock('#hooks/useDashboardWidget', () => ({
  useDashboardWidget: () => ({ data: mocks.widget, isPending: false }),
}));

// The real hook resets to null on every new spreadsheet and the page then
// renders nothing; a fixed result keeps the controls on screen between picks.
vi.mock('#components/reports/useReport', () => ({
  useReport: () => reportData,
}));

vi.mock('#components/reports/spreadsheets/spending-spreadsheet', () => ({
  createSpendingSpreadsheet: mocks.createSpendingSpreadsheet,
}));

vi.mock('#reports/mutations', () => ({
  useUpdateDashboardWidgetMutation: () => ({ mutate: mocks.mutate }),
}));

const reportData: SpendingEntity = {
  intervalData: Array.from({ length: 28 }, (_, index) => ({
    months: {},
    day: String(index + 1).padStart(2, '0'),
    average: 0,
    compare: 0,
    compareTo: 0,
    budget: 0,
  })),
  totalDebts: 0,
  totalAssets: 0,
  totalTotals: 0,
};

// In tests monthUtils.currentMonth() is '2017-01'. With these transactions the
// month list runs from 2016-02 to 2017-06, so Compare (2017-01) and "to"
// (2016-12) each have other selectable months in their own year.
function transactionsHandler(name: string) {
  if (name === 'get-earliest-transaction') {
    return Promise.resolve({ date: '2016-02-15' });
  }
  if (name === 'get-latest-transaction') {
    return Promise.resolve({ date: '2017-06-10' });
  }
  return Promise.resolve(undefined);
}

function makeWidget(meta: SpendingWidget['meta']): SpendingWidget {
  return {
    id: 'spending-widget',
    type: 'spending-card',
    x: 0,
    y: 0,
    width: 4,
    height: 2,
    meta,
    tombstone: false,
    dashboard_page_id: 'main',
  };
}

function renderSpending() {
  return render(
    <TestProviders>
      <MemoryRouter initialEntries={['/reports/spending/spending-widget']}>
        <Routes>
          <Route path="/reports/spending/:id" element={<Spending />} />
        </Routes>
      </MemoryRouter>
    </TestProviders>,
  );
}

function lastSpreadsheetArgs() {
  const lastCall = mocks.createSpendingSpreadsheet.mock.lastCall;
  if (!lastCall) {
    throw new Error('createSpendingSpreadsheet was never called');
  }
  return lastCall[0];
}

// The only UI-specific part: find the month control by its current label.
// Until the month list loads, the Compare label belongs to a disabled
// placeholder, so wait for the enabled control.
async function findMonthTrigger(label: string) {
  return waitFor(() => {
    const trigger = screen.getByRole('button', { name: label });
    expect(trigger).toBeEnabled();
    return trigger;
  });
}

async function pickMonth(
  user: ReturnType<typeof userEvent.setup>,
  trigger: HTMLElement,
  month: string,
) {
  await user.click(trigger);
  await user.click(await screen.findByRole('button', { name: month }));
}

describe('Spending analysis month controls', () => {
  beforeEach(() => {
    mocks.send.mockReset();
    mocks.send.mockImplementation(transactionsHandler);
    mocks.createSpendingSpreadsheet.mockClear();
    mocks.mutate.mockClear();
    // A Live widget resolves to compare = current month (2017-01), with
    // compareTo keeping its one-month offset (2016-12).
    mocks.widget = makeWidget({
      compare: '2017-01',
      compareTo: '2016-12',
      isLive: true,
      mode: 'single-month',
    });
  });

  it('picking a different Compare month recalculates and switches Live to Static', async () => {
    const user = userEvent.setup();
    renderSpending();

    expect(
      await screen.findByRole('button', { name: 'Live' }),
    ).toBeInTheDocument();
    await pickMonth(user, await findMonthTrigger('Jan 2017'), 'March 2017');

    await waitFor(() => {
      expect(lastSpreadsheetArgs()).toMatchObject({
        compare: '2017-03',
        compareTo: '2016-12',
      });
    });
    expect(screen.getByRole('button', { name: 'Static' })).toBeInTheDocument();
  });

  it('saves the picked Compare month in the widget meta', async () => {
    const user = userEvent.setup();
    renderSpending();

    await pickMonth(user, await findMonthTrigger('Jan 2017'), 'March 2017');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(mocks.mutate).toHaveBeenCalledWith(
      {
        widget: {
          id: 'spending-widget',
          meta: expect.objectContaining({
            compare: '2017-03',
            compareTo: '2016-12',
            isLive: false,
            mode: 'single-month',
          }),
        },
      },
      expect.anything(),
    );
  });

  it('picking a single-month "to" month recalculates and stays Live', async () => {
    const user = userEvent.setup();
    renderSpending();

    await pickMonth(user, await findMonthTrigger('Dec 2016'), 'February 2016');

    await waitFor(() => {
      expect(lastSpreadsheetArgs()).toMatchObject({
        compare: '2017-01',
        compareTo: '2016-02',
      });
    });
    expect(screen.getByRole('button', { name: 'Live' })).toBeInTheDocument();
  });

  it('shows the average-range options for "to" in average mode', async () => {
    const user = userEvent.setup();
    renderSpending();

    await findMonthTrigger('Dec 2016');
    await user.click(screen.getByRole('button', { name: 'Average' }));
    await user.click(await findMonthTrigger('Last 3 months'));

    const menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('button')
        .map(item => item.textContent),
    ).toEqual([
      'Last 3 months',
      'Last 6 months',
      'Last 12 months',
      'YTD',
      'All time',
    ]);
  });

  it('disables "to" in budget mode and labels it Budgeted', async () => {
    const user = userEvent.setup();
    renderSpending();

    await findMonthTrigger('Dec 2016');
    // The mode button and the disabled "to" control are both named "Budgeted".
    await user.click(screen.getByRole('button', { name: 'Budgeted' }));

    const budgetedControls = await screen.findAllByRole('button', {
      name: 'Budgeted',
    });
    expect(budgetedControls).toHaveLength(2);
    expect(
      budgetedControls.filter(button => button.hasAttribute('disabled')),
    ).toHaveLength(1);
  });

  it('keeps compareTo when switching between modes', async () => {
    const user = userEvent.setup();
    renderSpending();

    await pickMonth(user, await findMonthTrigger('Dec 2016'), 'February 2016');
    await user.click(screen.getByRole('button', { name: 'Average' }));
    await user.click(screen.getAllByRole('button', { name: 'Budgeted' })[0]);
    await user.click(screen.getByRole('button', { name: 'Single month' }));

    expect(lastSpreadsheetArgs()).toMatchObject({ compareTo: '2016-02' });
    expect(await findMonthTrigger('Feb 2016')).toBeInTheDocument();
  });

  it('disables months outside the transaction range in the Compare picker', async () => {
    const user = userEvent.setup();
    renderSpending();

    await user.click(await findMonthTrigger('Jan 2017'));

    expect(screen.getByRole('button', { name: 'June 2017' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'July 2017' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Previous' }));

    expect(screen.getByRole('button', { name: 'February 2016' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'January 2016' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
  });

  it('re-picking the current Compare month changes nothing and stays Live', async () => {
    const user = userEvent.setup();
    renderSpending();

    await user.click(await findMonthTrigger('Jan 2017'));
    const callsBefore = mocks.createSpendingSpreadsheet.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'January 2017' }));

    expect(mocks.createSpendingSpreadsheet).toHaveBeenCalledTimes(callsBefore);
    expect(screen.getByRole('button', { name: 'Live' })).toBeInTheDocument();
  });

  it('shows the Compare month as a disabled button until the month list loads', async () => {
    // The transaction lookups never resolve, so the month list stays empty.
    mocks.send.mockImplementation(() => new Promise(() => undefined));
    renderSpending();

    expect(
      await screen.findByRole('button', { name: 'Jan 2017' }),
    ).toBeDisabled();
  });

  it('shows the single-month "to" month as a disabled button until the month list loads', async () => {
    // The transaction lookups never resolve, so the month list stays empty.
    mocks.send.mockImplementation(() => new Promise(() => undefined));
    renderSpending();

    expect(
      await screen.findByRole('button', { name: 'Dec 2016' }),
    ).toBeDisabled();
  });
});
