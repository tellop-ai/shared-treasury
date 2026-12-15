import { Scale } from 'lucide-react';

import { Badge } from '@/components/ui/badge';

import { getLocale, t } from '../lib/i18n/index.js';
import { TEST_MONEY_CONTRACT } from '../lib/stellar/deployment.ts';
import { loadContractRecord } from '../lib/stellar/server.ts';

import { TreasuryArea } from './treasury-area.tsx';
import { GoodToKnow } from './treasury-rules.tsx';

/**
 * The first page: a shared treasury on Stellar's test network. A group keeps
 * test XLM in it, and a payment leaves only after members who hold more than
 * half of the votes approve it.
 *
 * `data-tellop-app-marker` is what Tellop looks for to know that the page has
 * really drawn. Keep it on the outermost element of the first page.
 *
 * The page opens with the app's name, one sentence on what it is, and the line
 * that says this is the test network and test XLM has no real value. Then
 * comes the working part (`treasury-area.tsx`), which also holds "How it
 * works", and at the foot three things to know (`treasury-rules.tsx`).
 *
 * The app has two contracts, `contracts/membership/` and `contracts/treasury/`.
 * Tellop writes a record for each one when the person publishes, so this page
 * reads both records on every request (never imports them: they are not there
 * until then) and hands only the two addresses down. Until both are there, the
 * page asks the network for nothing and shows an example and what to fill in.
 * The test money's address for that guide comes from the kit's own constant.
 * The server reaches no network.
 *
 * The look is in `globals.css` under "The shared treasury's page".
 */
export const dynamic = 'force-dynamic';

export default async function Page() {
  const locale = getLocale();
  const membership = await loadContractRecord('membership');
  const treasury = await loadContractRecord('treasury');

  return (
    <main className="hall-page" data-tellop-app-marker="ok">
      <header className="hall-front">
        <div className="hall-front-main">
          <div className="hall-front-name">
            <span aria-hidden="true" className="hall-seal">
              <Scale className="size-6" />
            </span>
            <h1 className="hall-title font-heading">{t('app.title', locale)}</h1>
          </div>
          <p className="hall-tagline">{t('app.tagline', locale)}</p>
          <p className="hall-lead">{t('treasury.introWhat', locale)}</p>
        </div>
        <p className="hall-slip">
          <Badge variant="secondary">{t('stellar.testNetwork', locale)}</Badge>
          <span>{t('stellar.testMoneyApp', locale)}</span>
        </p>
      </header>

      <TreasuryArea
        locale={locale}
        membershipId={membership.published ? membership.contractId : null}
        testMoneyContract={TEST_MONEY_CONTRACT}
        treasuryId={treasury.published ? treasury.contractId : null}
      />

      <GoodToKnow locale={locale} />
    </main>
  );
}
