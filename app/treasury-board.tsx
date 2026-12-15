'use client';

import { ArrowDown, CircleAlert, Coins, ScrollText, Users } from 'lucide-react';

import { Button } from '@/components/ui/button';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';

import { problemWords } from './stellar-problems.ts';
import { NoticeSteps } from './treasury-forms.tsx';
import { BoardWords, ExampleFigures, NotPublishedSlip, NoticeBoard, ProposalNotice, TreasuryFigures } from './treasury-parts.tsx';
import type { Standings } from './treasury-reading.ts';
import { membersShare, membersWords, noticeActions, noticeView, openDaysWords, testMoneyWords } from './treasury-view.ts';
import type { BoardView, Seat, ShownBoard } from './treasury-view.ts';
import { shortAddress } from './wallet-report.ts';

/**
 * The treasury as the page found it, one state at a time: not published yet
 * (the example's figures, marked as one, with a slip that says so), being
 * read, read, gone with a cleared test network, put away after a long quiet
 * spell, or out of reach. And below it, the proposed payments.
 *
 * Both pieces take what `treasury-view.ts` decided and hold no state of their
 * own, so the checks in `tests/` draw every state without a network or a
 * wallet. `treasury-area.tsx` hands them what it read.
 *
 * A button is drawn only where a press can help: "Read again" is there for a
 * treasury that was read and for a passing problem, and not for a treasury that
 * is gone or put away, which no reading brings back.
 *
 * A treasury that was just published says what comes next: the band shows
 * "give the first membership" and "pay the first test XLM in" as two slips,
 * and the board shows one blank notice that says who posts the first one.
 */

/** The treasury's own card, in the state the board is in. `stale` marks a shown treasury whose last reading failed. */
export function TreasuryState(props: {
  readonly locale: Locale;
  readonly board: BoardView;
  readonly stale: boolean;
  /** Whether a wallet step is underway: the button rests then. */
  readonly busy: boolean;
  readonly onReadAgain: () => void;
}) {
  const { locale, board } = props;
  const readAgain = (
    <Button disabled={props.busy} onClick={props.onReadAgain} variant="outline">
      {t('treasury.readAgain', locale)}
    </Button>
  );
  switch (board.kind) {
    case 'not-published':
      return (
        <ExampleFigures locale={locale}>
          <NotPublishedSlip body={t('treasury.notPublishedBody', locale)} title={t('treasury.notPublishedTitle', locale)}>
            <a className="hall-link" href="#before-you-publish">
              <ArrowDown aria-hidden="true" className="size-4" />
              {t('treasury.guideJump', locale)}
            </a>
          </NotPublishedSlip>
        </ExampleFigures>
      );
    case 'reading':
      return <BoardWords lines={[t('treasury.reading', locale)]} state="reading" title={t('treasury.boardTitle', locale)} />;
    case 'gone':
      return (
        <BoardWords lines={[problemWords('contract-not-found', locale), t('treasury.goneBody', locale)]} state="gone" title={t('treasury.goneTitle', locale)} />
      );
    case 'archived':
      return (
        <BoardWords lines={[t('treasury.archivedBody', locale), t('treasury.archivedNext', locale)]} state="archived" title={t('treasury.archivedTitle', locale)} />
      );
    case 'problem':
      return (
        <BoardWords lines={[problemWords(board.reason, locale)]} state="problem" title={t('treasury.boardTitle', locale)}>
          {readAgain}
        </BoardWords>
      );
    case 'shown':
      return (
        <TreasuryFigures
          balanceWords={testMoneyWords(board.balance, locale)}
          locale={locale}
          membersShare={membersShare(board.members, board.mostMembers)}
          membersWords={membersWords(board.members, board.mostMembers, locale)}
          openDaysWords={openDaysWords(board.openDays, locale)}
        >
          <div className="hall-clock-notes">
            <p title={board.owner}>{t('treasury.ownerLine', locale, { owner: shortAddress(board.owner) })}</p>
            {board.members === 0 || board.balance === BigInt(0) ? (
              <div className="hall-next">
                {board.members === 0 ? (
                  <p className="hall-next-step">
                    <Users aria-hidden="true" className="size-4" />
                    <span>{t('treasury.noMembers', locale)}</span>
                  </p>
                ) : null}
                {board.balance === BigInt(0) ? (
                  <p className="hall-next-step">
                    <Coins aria-hidden="true" className="size-4" />
                    <span>{t('treasury.emptyTreasury', locale)}</span>
                  </p>
                ) : null}
              </div>
            ) : null}
            {props.stale ? (
              <p className="hall-clock-stale" role="status">
                {t('treasury.staleNote', locale)}
              </p>
            ) : null}
          </div>
          {readAgain}
        </TreasuryFigures>
      );
  }
}

/** Why the older proposals are not all shown, in words, or `null` when the last reading of them came. */
function olderProblemWords(board: ShownBoard, locale: Locale): string | null {
  if (board.olderProblem === null) return null;
  if (board.olderProblem === 'contract-archived') return t('treasury.olderArchived', locale);
  return `${t('treasury.olderProblem', locale)} ${problemWords(board.olderProblem, locale)}`;
}

/**
 * The proposed payments, the newest first, each with what it offers the
 * connected wallet. While older proposals are left, the board says how many are
 * shown and offers the next ones back, so an open proposal never drops out of
 * reach behind newer ones.
 */
export function Proposals(props: {
  readonly locale: Locale;
  readonly busy: boolean;
  readonly onBusy: (busy: boolean) => void;
  readonly onDone: () => void;
  /** Called when the person asks for older proposals. */
  readonly onOlder: () => void;
  readonly board: ShownBoard;
  readonly seat: Seat;
  readonly standings: Standings;
  readonly treasuryId: string;
  readonly wallet: string | null;
}) {
  const { locale, board, seat } = props;
  const note = seat.kind === 'none' ? seat.hint : null;
  const olderWords = olderProblemWords(board, locale);
  const bare = board.proposals.length === 0;
  return (
    <NoticeBoard locale={locale} note={bare ? null : note}>
      {bare ? (
        <div className="hall-empty">
          <span aria-hidden="true" className="hall-state-mark">
            <ScrollText className="size-5" />
          </span>
          <p className="hall-empty-title font-heading">{t('treasury.noProposals', locale)}</p>
          {note === null ? null : <p className="hall-quiet">{note}</p>}
        </div>
      ) : null}
      <ul className="hall-notices">
        {board.proposals.map((proposal) => {
          const view = noticeView(proposal, board.readAt, locale);
          const standing = Object.hasOwn(props.standings, proposal.id) ? props.standings[proposal.id] : null;
          return (
            <ProposalNotice key={proposal.id} locale={locale} notice={view}>
              <NoticeSteps
                actions={noticeActions(proposal, view.stage, seat, standing, board.balance)}
                busy={props.busy}
                locale={locale}
                onBusy={props.onBusy}
                onDone={props.onDone}
                proposal={proposal}
                treasuryId={props.treasuryId}
                wallet={props.wallet}
              />
            </ProposalNotice>
          );
        })}
      </ul>
      {board.olderLeft > 0 ? (
        <div className="hall-older" data-treasury-older="">
          <p className="hall-quiet">
            {t('treasury.newestOnly', locale, { shown: String(board.proposals.length), all: String(board.proposals.length + board.olderLeft) })}
          </p>
          {olderWords === null ? null : (
            <p className="hall-outcome" data-outcome="note" role="status">
              <CircleAlert aria-hidden="true" className="size-4" />
              <span>{olderWords}</span>
            </p>
          )}
          {board.olderProblem === 'contract-archived' ? null : (
            <Button disabled={props.busy} onClick={props.onOlder} variant="outline">
              {t('treasury.showOlder', locale)}
            </Button>
          )}
        </div>
      ) : null}
    </NoticeBoard>
  );
}
