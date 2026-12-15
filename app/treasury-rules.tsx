import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';

/**
 * The shared treasury's rules in words, kept below the working part so the
 * first screen is the treasury itself: "How it works" in five short steps
 * (beside the board on a wide screen), and three things a group should know
 * before it relies on the treasury (at the foot of the page).
 *
 * Both pieces only draw words. They hold no state and press nothing.
 *
 * The look is in `globals.css` under "The shared treasury's page".
 */

/** The five steps of "How it works", in order. Each key is written out, so Tellop's word checks see it. */
function steps(locale: Locale): readonly { readonly title: string; readonly body: string }[] {
  return [
    { title: t('treasury.stepOneTitle', locale), body: t('treasury.stepOneBody', locale) },
    { title: t('treasury.stepTwoTitle', locale), body: t('treasury.stepTwoBody', locale) },
    { title: t('treasury.stepThreeTitle', locale), body: t('treasury.stepThreeBody', locale) },
    { title: t('treasury.stepFourTitle', locale), body: t('treasury.stepFourBody', locale) },
    { title: t('treasury.stepFiveTitle', locale), body: t('treasury.stepFiveBody', locale) },
  ];
}

/** "How it works": the five steps as one numbered list, each number joined to the next by a line. */
export function HowItWorks({ locale }: { readonly locale: Locale }) {
  return (
    <section aria-labelledby="how-it-works" className="hall-how">
      <h2 className="hall-heading font-heading" id="how-it-works">
        {t('treasury.howTitle', locale)}
      </h2>
      <ol className="hall-steps">
        {steps(locale).map((step, at) => (
          <li className="hall-step" key={step.title}>
            <span aria-hidden="true" className="hall-step-number">
              {at + 1}
            </span>
            <div>
              <h3 className="hall-step-title">{step.title}</h3>
              <p className="hall-step-body">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * Three things to know, each under its own heading: what the app shows about
 * Stellar, that the owner alone chooses the members, and what "more than half"
 * means for a small group. They stay in sight, never behind a press: the
 * owner's power is a fact a group relies on.
 */
export function GoodToKnow({ locale }: { readonly locale: Locale }) {
  return (
    <section aria-labelledby="good-to-know" className="hall-notes">
      <h2 className="hall-heading font-heading" id="good-to-know">
        {t('treasury.notesTitle', locale)}
      </h2>
      <div className="hall-notes-grid">
        <div className="hall-note">
          <h3>{t('treasury.noteStellarTitle', locale)}</h3>
          <p>{t('treasury.introStellar', locale)}</p>
        </div>
        <div className="hall-note">
          <h3>{t('treasury.noteOwnerTitle', locale)}</h3>
          <p>{t('treasury.ownerNote', locale)}</p>
        </div>
        <div className="hall-note">
          <h3>{t('treasury.noteMajorityTitle', locale)}</h3>
          <p>{t('treasury.majorityNote', locale)}</p>
        </div>
      </div>
    </section>
  );
}
