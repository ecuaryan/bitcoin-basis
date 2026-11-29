/**
 * Federal figures for tax year 2024, from Rev. Proc. 2023-34: § 3.01 rate tables, § 3.03 capital gains
 * rate amounts, § 3.15 standard deduction, § 3.43 gift annual exclusion.
 * Qualifying surviving spouse uses the joint figures. Amounts in cents.
 */

import type { FederalTable } from '../types.ts';
import { brackets, CAPITAL_LOSS_LIMIT, NIIT_THRESHOLD, STATUTORY_SOURCES } from './statutory.ts';

const joint = brackets([23_200_00, 94_300_00, 201_050_00, 383_900_00, 487_450_00, 731_200_00]);

export const FEDERAL_2024: FederalTable = {
  year: 2024,
  sources: [{ title: 'Rev. Proc. 2023-34', url: 'https://www.irs.gov/pub/irs-drop/rp-23-34.pdf' }, ...STATUTORY_SOURCES],
  ordinary: {
    'married-joint': joint,
    'qualifying-surviving-spouse': joint,
    'head-of-household': brackets([16_550_00, 63_100_00, 100_500_00, 191_950_00, 243_700_00, 609_350_00]),
    single: brackets([11_600_00, 47_150_00, 100_525_00, 191_950_00, 243_725_00, 609_350_00]),
    'married-separate': brackets([11_600_00, 47_150_00, 100_525_00, 191_950_00, 243_725_00, 365_600_00]),
  },
  standardDeduction: { 'married-joint': 29_200_00, 'qualifying-surviving-spouse': 29_200_00, 'head-of-household': 21_900_00, single: 14_600_00, 'married-separate': 14_600_00 },
  longTerm: {
    'married-joint': { zeroTop: 94_050_00, fifteenTop: 583_750_00 },
    'qualifying-surviving-spouse': { zeroTop: 94_050_00, fifteenTop: 583_750_00 },
    'married-separate': { zeroTop: 47_025_00, fifteenTop: 291_850_00 },
    'head-of-household': { zeroTop: 63_000_00, fifteenTop: 551_350_00 },
    single: { zeroTop: 47_025_00, fifteenTop: 518_900_00 },
  },
  niitThreshold: NIIT_THRESHOLD,
  capitalLossLimit: CAPITAL_LOSS_LIMIT,
  giftAnnualExclusion: 18_000_00,
};
