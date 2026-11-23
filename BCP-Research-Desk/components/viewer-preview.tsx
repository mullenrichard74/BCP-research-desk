'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, Globe } from 'lucide-react';
import type { ViewerOpportunity } from '../lib/viewer-data';

function Badge({ value }: { value: string }) {
  return <span className={'badge ' + value.toLowerCase().replaceAll(' ', '-')}>{value}</span>;
}

export function ViewerPreview({ onOpenLedger }: { onOpenLedger: () => void }) {
  const [opportunities, setOpportunities] = useState<ViewerOpportunity[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/viewer-opportunities', {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error('Viewer data request failed');
        return response.json();
      })
      .then((payload: unknown) => {
        if (
          !payload ||
          typeof payload !== 'object' ||
          !Array.isArray((payload as { opportunities?: unknown }).opportunities)
        ) {
          throw new Error('Viewer data response was invalid');
        }
        setOpportunities((payload as { opportunities: ViewerOpportunity[] }).opportunities);
        setState('ready');
      })
      .catch(() => {
        if (!controller.signal.aborted) setState('error');
      });

    return () => controller.abort();
  }, []);

  return <>
    <div className="page-heading"><div><div className="eyebrow">BCP / RESEARCH DESK</div><h1>Opportunity, explained.</h1><p>A viewer preview for Black entrepreneurs and everyday workers.</p></div></div>
    <div className="viewer-banner"><span className="eyebrow">ECONOMIC POWER TO THE PEOPLE</span><h1>Where does the money go?<br/><em>And where can you fit in?</em></h1><p>Understand the project, the work, and the next step—without losing sight of what we do not yet know.</p></div>
    <div className="note">Private preview. Only records approved for publication and meeting every publishing requirement appear here. OPEN records also require all verification checks.</div>
    {state === 'loading' && <div className="empty panel"><p>Loading approved viewer summaries…</p></div>}
    {state === 'error' && <div className="empty panel"><Globe size={36}/><h3>Viewer data is unavailable</h3><p>Check that this preview is available under the current access policy, then try again.</p></div>}
    {state === 'ready' && opportunities.map((opportunity, index) => <article className="panel viewer-card" key={`${opportunity.project ?? ''}-${opportunity.company ?? ''}-${index}`}>
      <div className="section-top"><span className="eyebrow">{opportunity.category}</span><div className="section-top"><Badge value={opportunity.classification}/><Badge value={opportunity.evidence}/></div></div>
      <h2>{opportunity.project || opportunity.company}</h2>
      <p>{opportunity.summary}</p>
      <dl>
        <dt>What work is involved?</dt><dd>{opportunity.scope || 'Unknown'}</dd>
        <dt>Who can participate?</dt><dd>{opportunity.eligibility || 'Eligibility still needs verification'}</dd>
        <dt>Deadline</dt><dd>{opportunity.deadline || 'Unknown — do not assume bidding is open'}</dd>
        <dt>Award value</dt><dd>{opportunity.value || 'Unknown'}</dd>
        <dt>What can I do next?</dt><dd>{opportunity.next}</dd>
        <dt>Limitations / what remains unknown</dt><dd>{opportunity.limitations}</dd>
        <dt>Verification date</dt><dd>{opportunity.verified || 'Not provided'}</dd>
      </dl>
      {opportunity.status && <Badge value={opportunity.status}/>}
    </article>)}
    {state === 'ready' && !opportunities.length && <div className="empty panel"><Globe size={36}/><h3>No eligible viewer summaries selected yet</h3><p>Choose “Yes” only after the record meets the publishing requirements.<br/>OPEN records also require all verification checks.</p><button onClick={onOpenLedger}>Go to the ledger <ArrowRight size={16}/></button></div>}
  </>;
}