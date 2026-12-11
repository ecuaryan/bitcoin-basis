import { useSearchParams } from 'react-router';
import { PageHeader } from '../../ui/PageHeader.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { Borrow } from './Borrow.tsx';
import { Buy } from './Buy.tsx';
import { Sell } from './Sell.tsx';
import { WhatIfPriceProvider } from './what-if-price.tsx';

type Mode = 'sell' | 'borrow' | 'buy';

/**
 * What if: plan a sale, a loan or a purchase before doing it, at today's price or one you type. Nothing here changes your
 * records unless you log it.
 */
export function WhatIf() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('mode');
  const mode: Mode = asked === 'borrow' || asked === 'buy' ? asked : 'sell';
  const setMode = (m: Mode) => setParams(m === 'sell' ? {} : { mode: m }, { replace: true });
  return (
    <WhatIfPriceProvider>
      <div className="flex flex-col gap-4 lg:gap-6">
        <PageHeader title="What if" visibleOnPhone />
        <Segmented<Mode>
          label="What if"
          value={mode}
          onChange={setMode}
          className="w-full lg:max-w-sm"
          options={[
            { value: 'sell', label: 'Sell' },
            { value: 'borrow', label: 'Borrow' },
            { value: 'buy', label: 'Buy' },
          ]}
        />
        {mode === 'sell' ? <Sell /> : mode === 'borrow' ? <Borrow /> : <Buy />}
      </div>
    </WhatIfPriceProvider>
  );
}
