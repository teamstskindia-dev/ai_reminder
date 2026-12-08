import type { Metadata } from 'next';

import { TestAccountsView } from './test-accounts-view';

export const metadata: Metadata = { title: 'Test accounts' };

export default function TestAccountsPage() {
  return <TestAccountsView />;
}
