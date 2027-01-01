// The Activity/History panels are opened from the file title arrow menu (Figma parity), not right panel tabs.
import { screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

export async function openMenuPanel(user: UserEvent, panel: 'Activity' | 'History'): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'File menu' }));
  // The History menu item is labelled "Version history".
  await user.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: panel === 'History' ? 'Version history' : panel }));
}
