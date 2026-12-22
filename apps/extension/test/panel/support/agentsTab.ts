import { screen, within } from '@testing-library/react';

/** Each card of the Agents tab, top to bottom, as a screen reader names and describes it. */
export function cards(): { readonly title: string; readonly state: string }[] {
  const list = screen.queryByRole('list', { name: 'Tasks' });
  if (!list) return [];
  return within(list)
    .queryAllByRole('article')
    .map((card) => {
      const titleId = card.getAttribute('aria-labelledby') ?? '';
      const stateId = card.getAttribute('aria-describedby') ?? '';
      return { title: document.getElementById(titleId)?.textContent ?? '', state: document.getElementById(stateId)?.textContent ?? '' };
    });
}

/** The line at the top of the list of tasks, which describes it. */
export function summary(): string | null | undefined {
  const list = screen.getByRole('list', { name: 'Tasks' });
  return document.getElementById(list.getAttribute('aria-describedby') ?? '')?.textContent;
}

/** The label of the tab in front, with what a screen reader hears of its mark. */
export const selectedTab = () => screen.getAllByRole('tab').find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent;
