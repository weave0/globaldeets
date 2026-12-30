(() => {
  'use strict';

  const endpoint = '/api/intelligence/observatory/coverage';
  const body = document.body;
  const errorPanel = document.getElementById('observatory-error');

  load().catch(() => failClosed());

  async function load() {
    const response = await fetch(endpoint, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`Observatory API returned ${response.status}`);
    const data = await response.json();
    assertSafePayload(data);
    render(data);
    body.dataset.observatoryReady = 'true';
  }

  function assertSafePayload(data) {
    if (!data || typeof data !== 'object') throw new Error('Observatory payload missing');
    if (data.observatoryId !== 'coverage-evidence') throw new Error('Observatory identity mismatch');
    if (data.integrity?.valid !== true) throw new Error('Observatory integrity invalid');
    if (data.integrity?.localReporting?.valid !== true) throw new Error('Local reporting integrity invalid');
    if (
      data.rules?.truthScore !== false ||
      data.rules?.editorialVerdict !== false ||
      data.rules?.compositeCoverageScore !== false ||
      data.rules?.publisherQualityScore !== false ||
      data.rules?.newsCoverageIsEvidenceCoverage !== false ||
      data.rules?.collectionEligibilityRequiresEndpointReview !== true
    ) {
      throw new Error('Observatory semantic contract changed');
    }
    for (const field of [
      'newsCoverage',
      'sourceRights',
      'institutionalEvidence',
      'evidenceCoverage',
      'localReporting',
    ]) {
      if (!data[field] || typeof data[field] !== 'object') throw new Error(`${field} missing`);
    }
    if (
      data.localReporting.rules?.routingRegionIsGeographicScope !== false ||
      data.localReporting.rules?.publisherOriginIsEventLocality !== false ||
      data.localReporting.rules?.sourceScopeMakesEveryItemLocal !== false ||
      data.localReporting.rules?.localReportingIsPrimaryEvidence !== false ||
      data.localReporting.rules?.localPublisherImpliesIndependentCorroboration !== false ||
      data.localReporting.rules?.observatoryIsAdmissionAuthority !== false ||
      data.localReporting.rules?.automaticSourceWeighting !== false
    ) {
      throw new Error('Local reporting semantic contract changed');
    }
    if (!Array.isArray(data.gaps)) throw new Error('Gap inventory missing');
  }

  function render(data) {
    setText('integrity-status', 'Available');
    const status = document.getElementById('integrity-status');
    if (status) status.dataset.state = 'valid';
    setText('generated-at', formatDateTime(data.generatedAt));

    const dossiers = array(data.evidenceCoverage.dossiers);
    const unresolvedClaims = dossiers.reduce((sum, dossier) => sum + number(dossier.unresolvedClaimCount), 0);
    const corrections = dossiers.reduce((sum, dossier) => sum + number(dossier.correctionCount), 0);
    const evidenceRecords = dossiers.reduce((sum, dossier) => sum + number(dossier.evidenceCount), 0);

    renderInto('baseline-grid', [
      metric(data.newsCoverage.totalSources, 'News sources we follow'),
      metric(data.newsCoverage.gapCount, 'Known news coverage gaps'),
      metric(data.localReporting.sourceCount, 'Local reporting sources'),
      metric(data.localReporting.jurisdictionCount, 'Local reporting areas'),
      metric(data.sourceRights.legacyUnreviewedSources, 'Publisher permissions awaiting review'),
      metric(data.institutionalEvidence.reviewedSources, 'Public institutions reviewed'),
      metric(data.institutionalEvidence.collectionEligibleSources, 'Public record sources ready to use'),
      metric(data.evidenceCoverage.dossierCount, 'Published story guides'),
      metric(evidenceRecords, 'Records in story guides'),
      metric(unresolvedClaims, 'Open questions in story guides'),
      metric(corrections, 'Published corrections'),
    ]);

    renderInto(
      'region-list',
      array(data.newsCoverage.regions).map(region =>
        record(
          titleCase(region.region || 'unknown'),
          region.sourceCount,
          `${region.languageCount} source language${region.languageCount === 1 ? '' : 's'} · ${array(region.languages).join(', ') || 'language identities unavailable'}`
        )
      )
    );

    renderInto(
      'evidence-class-list',
      array(data.evidenceCoverage.evidenceClasses).map(item =>
        record(titleCase(item.documentType), item.count, 'Document type')
      )
    );

    const local = data.localReporting;
    const localRecords = array(local.sources).map(source =>
      record(
        publisherName(source.sourceId),
        array(source.jurisdictionIds).join(', '),
        'Publisher’s stated coverage area'
      )
    );
    const blockedLocal = array(local.researchCandidates).map(candidate =>
      record(
        `${candidate.name} — research only`,
        'Not in reader',
        'We are still reviewing how to include reporting from this publisher.'
      )
    );
    renderInto('local-reporting-summary', [
      record('Local coverage areas', local.jurisdictionCount, joinIds(local.jurisdictionIds)),
      record('Publishing organizations', local.operatorCount, joinIds(local.operators)),
      ...localRecords,
      ...blockedLocal,
    ]);

    const rights = data.sourceRights;
    renderInto('rights-summary', [
      record('Publishers reviewed', rights.reviewedLiveSources, publisherNames(rights.reviewedLiveSourceIds)),
      record('Awaiting permission review', rights.legacyUnreviewedSources, publisherNames(rights.legacyUnreviewedSourceIds)),
      record('Restricted use', array(rights.remediationSourceIds).length, publisherNames(rights.remediationSourceIds)),
      record('Permissions unclear', array(rights.unknownRightsSourceIds).length, publisherNames(rights.unknownRightsSourceIds)),
      record('Publishers under consideration', array(rights.researchCandidates).length, array(rights.researchCandidates).map(item => item.name).join(' · ')),
    ]);

    const institutional = data.institutionalEvidence;
    renderInto('institutional-summary', [
      record('Institutions reviewed', institutional.reviewedSources, 'Organization and type of information checked'),
      record('Potential original record sources', institutional.issuingPrimarySources, 'Not all are ready to use'),
      record('Directory links', institutional.directoryOnlySources, 'Visit these organizations directly'),
      record('Data access reviewed', institutional.endpointReviewedSources, 'Access method checked'),
      record('Ready to collect', institutional.collectionEligibleSources, 'Access and permissions reviewed'),
    ]);

    renderInto('dossier-list', dossiers.map(dossierCard));
    renderInto('gap-list', array(data.gaps).map(gapCard));
  }

  function dossierCard(dossier) {
    const eventsWithoutPrimary = array(dossier.eventCoverage).filter(event => !event.hasPrimaryEvidence).length;
    const eventsWithoutReporting = array(dossier.eventCoverage).filter(event => event.reportingSourceCount === 0).length;
    return element('article', 'dossier-card', [
      element('p', 'eyebrow', ['Story guide']),
      element('h3', '', [dossier.title || dossier.dossierId]),
      dossier.dossierId === 'santa-ynez-pipeline' ? dossierLink() : null,
      element('div', 'dossier-meta', [
        tag(`${dossier.eventCount} events`),
        tag(`${dossier.claimCount} claims`),
        tag(`${dossier.evidenceCount} evidence records`),
        tag(`${dossier.unresolvedClaimCount} unresolved claims`),
        tag(`${dossier.correctionCount} corrections`),
      ]),
      element('p', '', [
        `${eventsWithoutPrimary} event${eventsWithoutPrimary === 1 ? '' : 's'} without linked primary evidence; ${eventsWithoutReporting} without linked news reporting.`,
      ]),
      element(
        'div',
        'event-list',
        array(dossier.eventCoverage).map(event =>
          element('div', 'event-row', [
            `${event.title || event.eventId} — ${event.primaryEvidenceCount} primary evidence · ${event.reportingSourceCount} reporting source${event.reportingSourceCount === 1 ? '' : 's'}`,
          ])
        )
      ),
    ]);
  }

  function dossierLink() {
    const link = element('a', '', ['Read the evidence guide']);
    link.href = '/dossiers/santa-ynez-pipeline/';
    return link;
  }

  function gapCard(gap) {
    const descriptions = {
      'correction-artifact-retention': ['Correction records', 'An earlier version of a corrected record is missing.'],
      'event-primary-evidence-gap': ['Missing original documents', 'Some events in our story guides do not yet link to original documents.'],
      'known-unknowns': ['Open questions', 'Some questions remain unanswered.'],
      'unresolved-claims': ['Unresolved claims', 'Some claims in our story guides need more evidence.'],
      'institutional-collection-eligibility': ['Public records', 'Many institutions are listed but not yet supplying records to GlobalDeets.'],
      'event-reporting-gap': ['Reporting gaps', 'Some events in our story guides have no linked news report.'],
      'single-reporting-source-event': ['Limited reporting', 'Some events have only one linked news report.'],
      'evidence-role': ['News and official records', 'Our news feed does not directly collect official records.'],
      'portfolio-language-concentration': ['Language coverage', 'Most of our news sources publish in English.'],
      'regional-redundancy': ['Limited regional coverage', 'Some regions have very few news sources.'],
      'source-admission-remediation': ['Publisher permissions', 'Some publishers have restrictions on how their material may be used here.'],
      'source-language-diversity': ['Language coverage', 'Some regions are represented only by English-language feeds.'],
      'degraded-source-health': ['Unavailable news sources', 'One or more publisher feeds were unavailable when last checked.'],
      'source-rights-review-debt': ['Publisher permissions', 'Some publishers are still awaiting review of usage terms.'],
      'source-admission-review': ['Publisher permissions', 'Some publishers are still awaiting review of usage terms.'],
      'geographic-scope': ['Local reporting', 'Coverage of local and regional reporting is limited.']
    };
    const [title, detail] = descriptions[gap.type] || ['Coverage limitation', 'A coverage detail still needs review.'];
    return element('article', 'gap-card', [
      element('h3', '', [title]),
      element('p', '', [detail]),
    ]);
  }

  function metric(value, label) {
    return element('article', 'metric-card', [
      element('p', 'metric-number', [displayValue(value)]),
      element('p', 'metric-label', [label]),
    ]);
  }

  function record(label, value, detail) {
    return element('div', 'record', [
      element('div', 'record-row', [
        element('span', '', [label]),
        element('span', 'record-value', [displayValue(value)]),
      ]),
      detail ? element('p', 'record-detail', [detail]) : null,
    ]);
  }

  function tag(text) {
    return element('span', 'tag', [text]);
  }

  function element(tagName, className, children = []) {
    const node = document.createElement(tagName);
    if (className) node.className = className;
    for (const child of children) {
      if (child == null) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function renderInto(id, nodes) {
    const target = document.getElementById(id);
    if (!target) return;
    target.replaceChildren(...nodes.filter(Boolean));
  }

  function setText(id, value) {
    const target = document.getElementById(id);
    if (target) target.textContent = value == null ? '—' : String(value);
  }

  function failClosed() {
    body.dataset.observatoryReady = 'false';
    const status = document.getElementById('integrity-status');
    if (status) {
      status.textContent = 'Unavailable';
      status.dataset.state = 'invalid';
    }
    for (const id of [
      'baseline-grid',
      'region-list',
      'evidence-class-list',
      'local-reporting-summary',
      'rights-summary',
      'institutional-summary',
      'dossier-list',
      'gap-list',
    ]) {
      const target = document.getElementById(id);
      if (target) target.replaceChildren();
    }
    if (errorPanel) errorPanel.hidden = false;
  }

  function displayValue(value) {
    if (value == null) return 'Unavailable';
    if (typeof value === 'number') return new Intl.NumberFormat('en-US').format(value);
    if (Array.isArray(value)) return value.join(', ');
    return String(value);
  }

  function formatDateTime(value) {
    if (!value) return 'Unavailable';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
  }

  function joinIds(values) {
    const items = array(values);
    return items.length ? items.join(' · ') : 'None';
  }

  function publisherName(value) {
    const names = {'ap':'AP','bbc-world':'BBC World','cna':'CNA','dw':'DW','nhk':'NHK','npr':'NPR','calmatters':'CalMatters','abc-australia':'ABC Australia'};
    return names[value] || titleCase(value);
  }

  function publisherNames(values) { return array(values).map(publisherName).join(' · ') || 'None'; }

  function titleCase(value) {
    return String(value || '')
      .replace(/[-_]/g, ' ')
      .replace(/\b\w/g, letter => letter.toUpperCase());
  }

  function array(value) {
    return Array.isArray(value) ? value : [];
  }

  function number(value) {
    return Number.isFinite(value) ? value : 0;
  }
})();
