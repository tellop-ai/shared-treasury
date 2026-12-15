'use client';

import { useState } from 'react';
import type { ReactNode } from 'react';
import { Archive, Check, CloudOff, Coins, Copy, Hourglass, SearchX, Users } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';

import { balanceLength, exampleView } from './treasury-view.ts';
import type { NoticeView } from './treasury-view.ts';

/**
 * The pieces the shared treasury's page is drawn from. Each one draws what it
 * is handed and decides nothing: every line arrives in words from
 * `treasury-view.ts`, and every button arrives as a child from
 * `treasury-forms.tsx`. So the same pieces draw the real treasury and the
 * example a person sees before publishing.
 *
 * The look is in `globals.css` under "The shared treasury's page".
 */

/**
 * The treasury's three figures, in the indigo band at the top of the page:
 * what it holds in the middle, the members on one side and how long a proposal
 * stays open on the other. `children` go in the band's foot: the lines and the
 * button for a treasury that was read, or the slip that says it is not
 * published yet.
 */
export function TreasuryFigures(props: {
  readonly locale: Locale;
  readonly balanceWords: string;
  readonly membersWords: string;
  /** How many of the memberships are given, from 0 to 100, for the meter under the count. Left out, no meter is drawn. */
  readonly membersShare?: number;
  readonly openDaysWords: string;
  /** Whether these are the example's numbers, which are then marked as one. */
  readonly example?: boolean;
  readonly children?: ReactNode;
}) {
  const { locale } = props;
  const membersLabel = t('treasury.membersLabel', locale);
  return (
    <section className="hall-clock">
      <div className="hall-clock-head">
        <h2 className="hall-clock-title">{t('treasury.boardTitle', locale)}</h2>
        {props.example ? <Badge variant="secondary">{t('treasury.exampleBadge', locale)}</Badge> : null}
      </div>
      <dl className="hall-figures">
        <div className="hall-figure hall-figure-main">
          <dt>
            <Coins aria-hidden="true" className="size-4" />
            {t('treasury.balanceLabel', locale)}
          </dt>
          <dd className="font-heading" data-length={balanceLength(props.balanceWords)}>
            {props.balanceWords}
          </dd>
        </div>
        <div className="hall-figure hall-figure-members">
          <dt>
            <Users aria-hidden="true" className="size-4" />
            {membersLabel}
          </dt>
          <dd>
            {props.membersWords}
            {props.membersShare === undefined ? null : (
              <Progress
                aria-label={`${membersLabel}: ${props.membersWords}`}
                className="hall-members-meter"
                locale={locale}
                value={props.membersShare}
              />
            )}
          </dd>
        </div>
        <div className="hall-figure hall-figure-days">
          <dt>
            <Hourglass aria-hidden="true" className="size-4" />
            {t('treasury.openDaysLabel', locale)}
          </dt>
          <dd>{props.openDaysWords}</dd>
        </div>
      </dl>
      {props.children === undefined ? null : <div className="hall-clock-foot">{props.children}</div>}
    </section>
  );
}

function stageBadge(stage: NoticeView['stage']): 'default' | 'outline' | 'secondary' {
  if (stage === 'ready') return 'default';
  return stage === 'open' ? 'outline' : 'secondary';
}

/**
 * One proposed payment, as a notice on the board: what it is on one side, its
 * tally on the other. The receiver's address is written out whole under the
 * line that names it, because approving is the only guard on where the money
 * goes; it is a quiet box, so the tally stays the loudest thing on a notice.
 * The tally's bar shows how much of the voting power approved; the line
 * that stands across it is where "more than half" begins. Both are the kit's
 * progress piece, which sets each width itself. `children` are the buttons and
 * lines for the connected wallet.
 */
export function ProposalNotice(props: { readonly notice: NoticeView; readonly locale: Locale; readonly children?: ReactNode }) {
  const { notice, locale } = props;
  return (
    <li className="hall-notice" data-stage={notice.stage}>
      <div className="hall-notice-what">
        <div className="hall-notice-head">
          <span className="hall-notice-number">{notice.title}</span>
          <Badge variant={stageBadge(notice.stage)}>{notice.stageWords}</Badge>
        </div>
        <h3 className="hall-notice-reason font-heading">{notice.reason}</h3>
        <p className="hall-notice-line">{notice.payWords}</p>
        {notice.receiverAddress === null ? null : (
          <p className="hall-notice-receiver" data-treasury-receiver="">
            <span className="hall-quiet">{t('treasury.noticeReceiverWhole', locale)}</span>
            <span className="hall-notice-address">{notice.receiverAddress}</span>
          </p>
        )}
      </div>
      <div className="hall-notice-vote">
        <div className="hall-tally">
          <div className="hall-tally-bar">
            <Progress aria-label={notice.tallyWords} className="hall-tally-votes" locale={locale} value={notice.share} />
            <Progress aria-hidden="true" className="hall-tally-needed" locale={locale} value={notice.neededShare} />
          </div>
          <p className="hall-tally-words">
            <span>{notice.tallyWords}</span>
            <span>{notice.neededWords}</span>
          </p>
        </div>
        <p className="hall-notice-small" title={notice.proposerAddress ?? undefined}>
          {notice.byWords}
          {notice.whenWords === null ? null : ` · ${notice.whenWords}`}
        </p>
        {props.children}
      </div>
    </li>
  );
}

/** The board: its heading, one quiet line under it when there is one, and its notices. `example` marks made-up notices as an example. */
export function NoticeBoard(props: {
  readonly locale: Locale;
  readonly note?: string | null;
  readonly example?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <section className="hall-board">
      <div className="hall-board-head">
        <h2 className="hall-heading font-heading">{t('treasury.proposalsTitle', props.locale)}</h2>
        {props.example ? <Badge variant="secondary">{t('treasury.exampleBadge', props.locale)}</Badge> : null}
      </div>
      {props.note === null || props.note === undefined ? null : <p className="hall-quiet">{props.note}</p>}
      {props.children}
    </section>
  );
}

/**
 * The example treasury's figures, which a person sees in the band before
 * publishing: fixed numbers, marked as an example, no network. `children` go
 * in the band's foot.
 */
export function ExampleFigures(props: { readonly locale: Locale; readonly children?: ReactNode }) {
  const example = exampleView(props.locale);
  return (
    <TreasuryFigures
      balanceWords={example.balanceWords}
      example
      locale={props.locale}
      membersShare={example.membersShare}
      membersWords={example.membersWords}
      openDaysWords={example.openDaysWords}
    >
      {props.children}
    </TreasuryFigures>
  );
}

/** The example board a person sees before publishing: three made-up notices, marked as an example, no network. */
export function ExampleBoard({ locale }: { readonly locale: Locale }) {
  const example = exampleView(locale);
  return (
    <div data-treasury-example="">
      <NoticeBoard example locale={locale} note={t('treasury.exampleNote', locale)}>
        <ul className="hall-notices">
          {example.notices.map((notice) => (
            <ProposalNotice key={notice.id} locale={locale} notice={notice} />
          ))}
        </ul>
      </NoticeBoard>
    </div>
  );
}

/** The board while the treasury is read for the first time: its heading over two blank sheets. Nothing in it moves. */
export function WaitingBoard({ locale }: { readonly locale: Locale }) {
  return (
    <NoticeBoard locale={locale}>
      <ul aria-hidden="true" className="hall-notices">
        <li className="hall-notice-blank" />
        <li className="hall-notice-blank" />
      </ul>
    </NoticeBoard>
  );
}

/**
 * A long value shown whole for copying, with a Copy button. The value stays
 * selectable text, so where the browser refuses the button a line says to
 * copy it by hand.
 */
export function CopyLine({ value, locale }: { readonly value: string; readonly locale: Locale }) {
  const [copy, setCopy] = useState<'rest' | 'copied' | 'refused'>('rest');
  const press = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopy('copied');
    } catch {
      setCopy('refused');
    }
  };
  return (
    <span className="hall-copy">
      <span className="hall-copy-value">{value}</span>
      <Button onClick={() => void press()} size="sm" variant="outline">
        {copy === 'copied' ? <Check aria-hidden="true" data-icon="inline-start" /> : <Copy aria-hidden="true" data-icon="inline-start" />}
        {copy === 'copied' ? t('treasury.copied', locale) : t('treasury.copy', locale)}
      </Button>
      {copy === 'refused' ? (
        <span className="hall-quiet" role="status">
          {t('treasury.copyRefused', locale)}
        </span>
      ) : null}
    </span>
  );
}

/**
 * What goes into each value before the person publishes. Getting the app
 * empties every address in its values, so the page says what belongs in each
 * one and shows the test money's address for copying. `testMoneyContract` comes
 * from the kit's own constant, handed down by the server page.
 *
 * Each contract and each value is named by the label a person sees on Tellop's
 * Stellar page, which writes a name such as `money_contract` as "Money
 * contract" in every language. The labels are words like any other, so they
 * live in the locale files.
 *
 * The card is two ruled rows, one for each contract: its name, then its
 * values, each value in a group of its own (`hall-value`).
 *
 * The card carries the name `before-you-publish`, which the link in the "not
 * published yet" slip jumps to.
 */
export function PublishGuide(props: {
  readonly locale: Locale;
  readonly testMoneyContract: string;
  /** The connected wallet's address, offered for the owner's value; `null` with no wallet. */
  readonly walletAddress: string | null;
}) {
  const { locale } = props;
  return (
    <Card className="hall-guide" data-treasury-guide="" id="before-you-publish">
      <CardHeader>
        <CardTitle>{t('treasury.guideTitle', locale)}</CardTitle>
        <CardDescription>{t('treasury.guideIntro', locale)}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="hall-guide-contracts">
          <section className="hall-guide-contract">
            <h3 className="hall-subheading">{t('treasury.guideMembership', locale)}</h3>
            <dl className="hall-values">
              <div className="hall-value hall-value-wide">
                <dt>{t('treasury.valueOwner', locale)}</dt>
                <dd>
                  {t('treasury.guideOwner', locale)}
                  {props.walletAddress === null ? null : (
                    <>
                      <span className="hall-quiet">{t('treasury.guideOwnerConnected', locale)}</span>
                      <CopyLine locale={locale} value={props.walletAddress} />
                    </>
                  )}
                </dd>
              </div>
            </dl>
          </section>
          <section className="hall-guide-contract">
            <h3 className="hall-subheading">{t('treasury.guideTreasury', locale)}</h3>
            <dl className="hall-values">
              <div className="hall-value hall-value-wide">
                <dt>{t('treasury.valueMoneyContract', locale)}</dt>
                <dd>
                  {t('treasury.guideMoney', locale)}
                  <CopyLine locale={locale} value={props.testMoneyContract} />
                </dd>
              </div>
              <div className="hall-value">
                <dt>{t('treasury.valueOpenDays', locale)}</dt>
                <dd>{t('treasury.guideDays', locale)}</dd>
              </div>
              <div className="hall-value">
                <dt>{t('treasury.valueMembership', locale)}</dt>
                <dd>{t('treasury.guideMembershipValue', locale)}</dd>
              </div>
            </dl>
          </section>
        </div>
        <p className="hall-guide-after">{t('treasury.guideAfter', locale)}</p>
      </CardContent>
    </Card>
  );
}

/** The mark beside a state said in words: a turning mark while the treasury is read, else a picture of what happened. */
function StateMark({ state }: { readonly state: 'reading' | 'gone' | 'archived' | 'problem' }) {
  switch (state) {
    case 'reading':
      return <Spinner aria-hidden="true" aria-label={undefined} className="size-5 motion-reduce:animate-none" role={undefined} />;
    case 'gone':
      return <SearchX aria-hidden="true" className="size-5" />;
    case 'archived':
      return <Archive aria-hidden="true" className="size-5" />;
    case 'problem':
      return <CloudOff aria-hidden="true" className="size-5" />;
  }
}

/**
 * A state of the whole treasury said in words: being read, gone, put away, or
 * out of reach. `state` chooses its mark and its look: the indigo band while
 * the treasury is read, a sheet with a copper edge for the others. `children`
 * is a button to read again.
 */
export function BoardWords(props: {
  readonly title: string;
  readonly lines: readonly string[];
  readonly state: 'reading' | 'gone' | 'archived' | 'problem';
  readonly children?: ReactNode;
}) {
  return (
    <section className="hall-state" data-state={props.state}>
      <span className="hall-state-mark">
        <StateMark state={props.state} />
      </span>
      <div className="hall-state-words">
        <h2 className="hall-state-title font-heading">{props.title}</h2>
        {props.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {props.children}
      </div>
    </section>
  );
}

/**
 * A slip in the band's foot that says the treasury is not published yet and
 * that what stands above it is an example. `children` is the link down to what
 * to fill in.
 */
export function NotPublishedSlip(props: { readonly title: string; readonly body: string; readonly children?: ReactNode }) {
  return (
    <div className="hall-posted">
      <p className="hall-posted-words">
        <strong className="hall-posted-title">{props.title}</strong> {props.body}
      </p>
      {props.children}
    </div>
  );
}
