// Panel Activity/History dibuka dari menu panah judul file (paritas Figma), bukan tab panel kanan.
import { screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

export async function openMenuPanel(user: UserEvent, panel: 'Activity' | 'History'): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'File menu' }));
  // Item menu History berlabel "Version history".
  await user.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: panel === 'History' ? 'Version history' : panel }));
}
