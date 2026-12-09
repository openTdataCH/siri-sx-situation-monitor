import { CdkVirtualScrollViewport, ScrollingModule } from '@angular/cdk/scrolling';
import { NgTemplateOutlet } from '@angular/common';
import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, Injector, input, linkedSignal, OnInit, signal, viewChild } from '@angular/core';
import { Subscription } from 'rxjs';

import { SearchableSelectComponent } from './searchable-select.component';
import { SituationXmlComponent } from './siri-sx/components/situation-xml.component';
import { BusinessOrganisationService } from './business-organisations';
import {
  AffectedJourneyView,
  AffectedLineView,
  AffectedStopView,
  InfoLink,
  LocalizedText,
  PassengerMessageView,
  PassengerTextContent,
  PtSituationListItem,
  SituationTemporalStatus,
  SupportedLanguage,
  TextContentSize,
  localizedValue
} from './siri-sx/models';
import { AffectedLineLinkService, PtSituationStore, SiriSxStage, SiriSxStreamService } from './siri-sx/services';

const PRIORITY_DESCRIPTIONS: Readonly<Partial<Record<number, string>>> = {
  1: ' — Emergency',
  3: ' — Operational event',
  4: ' — General information'
};
const TIMELINE_GRID_CELL_WIDTH = 200;
const TIMELINE_GRID_HOURS = 6;
const TIMELINE_GRID_OPTIONS = [
  { hours: 6, label: '6 hrs' },
  { hours: 24, label: '1 day' },
  { hours: 24 * 7, label: '1 week' },
  { hours: 24 * 30, label: '1 month' }
] as const;
const TIMELINE_MAX_HOURS = 24 * 30 * 12;
const MAX_SITUATIONS = 10000;

@Component({
  selector: 'app-siri-sx-browser',
  imports: [ScrollingModule, NgTemplateOutlet, SituationXmlComponent, SearchableSelectComponent],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AppComponent implements OnInit {
  public readonly viewMode = input<'browser' | 'timeline'>('browser');
  public readonly initialOwner = input('');
  protected readonly timelineGridCellWidth = TIMELINE_GRID_CELL_WIDTH;
  protected readonly timelineGridHours = signal<number>(TIMELINE_GRID_HOURS);
  protected readonly timelineGridOptions = TIMELINE_GRID_OPTIONS;

  private readonly siriSxStream = inject(SiriSxStreamService);
  private readonly affectedLineLinks = inject(AffectedLineLinkService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly messageViewport = viewChild(CdkVirtualScrollViewport);
  protected readonly businessOrganisations = inject(BusinessOrganisationService);
  protected readonly store = inject(PtSituationStore);

  protected readonly title = 'SIRI-SX Browser';
  protected readonly buildInfo = readBuildInfo();
  protected readonly buildCommitUrl = this.buildInfo
    ? `https://github.com/openTdataCH/siri-sx-situation-monitor/commit/${this.buildInfo.commit}`
    : undefined;
  protected readonly buildTimeLabel = this.buildInfo
    ? formatBuildTime(this.buildInfo.builtAt)
    : undefined;
  protected readonly parseState = signal<ParseState>({ status: 'idle' });
  protected readonly searchTerm = signal('');
  protected readonly language = signal<SupportedLanguage>('de');
  protected readonly messageSize = signal<TextContentSize>('large');
  protected readonly stage = signal<SiriSxStage>('prod');
  protected readonly filtersExpanded = signal(true);
  protected readonly priorityFilter = signal<number | null>(null);
  protected readonly operatorFilter = signal('');
  protected readonly noLineOperatorValue = '__no_line_operator__';
  protected readonly ownerFilter = linkedSignal(this.initialOwner);
  protected readonly sourceFilter = signal('');
  protected readonly causeFilter = signal('');
  protected readonly scopeTypeFilter = signal('');
  protected readonly perspectiveCombinationFilter = signal('');
  protected readonly validationIssuesOnly = signal(false);
  protected readonly activeNowOnly = signal(false);
  protected readonly unplannedOnly = signal(false);
  protected readonly now = signal(new Date());
  protected readonly activeView = signal<'messages' | 'invalid'>('messages');
  protected readonly showXml = signal(false);
  protected readonly selectedAction = signal<ActionSelection | null>(null);
  protected readonly affectedLineLinkStates = signal<ReadonlyMap<string, AffectedLineLinkState>>(new Map());
  protected readonly invalidSituations = this.siriSxStream.invalidSituations;
  protected readonly contentSizes: readonly TextContentSize[] = ['large', 'medium', 'small'];
  protected readonly priorityDescriptions = PRIORITY_DESCRIPTIONS;
  private streamSubscription?: Subscription;

  protected readonly textFilteredItems = computed(() => {
    const query = this.searchTerm().trim().toLocaleLowerCase();
    const language = this.language();
    if (!query) return this.store.items();

    return this.store.items().filter((item) => [
      item.id,
      item.alertCause,
      item.source.name,
      item.source.externalCode,
      item.summary(language),
      item.description(language),
      ...item.affectedOperatorRefs,
      ...item.affectedOperatorRefs.map((ref) =>
        this.businessOrganisations.displayName(ref, language)
      ),
      ...item.messages.map((action) => action.ownerRef),
      ...item.messages.map((action) =>
        this.businessOrganisations.displayName(action.ownerRef, language)
      ),
      ...item.affectedLines.map((line) => line.ref),
      ...item.affectedLineNames,
      ...item.affectedStops.map((stop) => stop.ref),
      ...item.affectedStopNames
    ].some((value) => value?.toLocaleLowerCase().includes(query)));
  });

  protected readonly facetBaseItems = computed(() => {
    const now = this.now();
    return this.textFilteredItems().filter((item) =>
      (!this.validationIssuesOnly() || item.validationIssues.length > 0)
      && (!this.activeNowOnly() || item.temporalStatus(now) === 'active')
      && (!this.unplannedOnly() || !item.planned)
    );
  });

  protected readonly operatorFacetItems = computed(() => {
    const priority = this.priorityFilter();
    const owner = this.ownerFilter();
    const source = this.sourceFilter();
    const cause = this.causeFilter();
    const scopeType = this.scopeTypeFilter();
    const perspectiveCombination = this.perspectiveCombinationFilter();
    return this.facetBaseItems().filter((item) =>
      (priority === null || item.priority === priority)
      && (!owner || item.messages.some((action) => action.ownerRef === owner))
      && (!source || item.source.name === source)
      && (!cause || item.alertCause === cause)
      && (!scopeType || item.messages.some((action) => action.scopeType === scopeType))
      && this.matchesPerspective(item, perspectiveCombination)
    );
  });

  protected readonly causeFacetItems = computed(() => {
    const priority = this.priorityFilter();
    const operator = this.operatorFilter();
    const owner = this.ownerFilter();
    const source = this.sourceFilter();
    const scopeType = this.scopeTypeFilter();
    const perspectiveCombination = this.perspectiveCombinationFilter();
    return this.facetBaseItems().filter((item) =>
      (priority === null || item.priority === priority)
      && this.matchesOperator(item, operator)
      && (!owner || item.messages.some((action) => action.ownerRef === owner))
      && (!source || item.source.name === source)
      && (!scopeType || item.messages.some((action) => action.scopeType === scopeType))
      && this.matchesPerspective(item, perspectiveCombination)
    );
  });

  protected readonly scopeTypeFacetItems = computed(() => {
    const priority = this.priorityFilter();
    const operator = this.operatorFilter();
    const owner = this.ownerFilter();
    const source = this.sourceFilter();
    const cause = this.causeFilter();
    const perspectiveCombination = this.perspectiveCombinationFilter();
    return this.facetBaseItems().filter((item) =>
      (priority === null || item.priority === priority)
      && this.matchesOperator(item, operator)
      && (!owner || item.messages.some((action) => action.ownerRef === owner))
      && (!source || item.source.name === source)
      && (!cause || item.alertCause === cause)
      && this.matchesPerspective(item, perspectiveCombination)
    );
  });

  protected readonly perspectiveCombinationFacetItems = computed(() => {
    const priority = this.priorityFilter();
    const operator = this.operatorFilter();
    const owner = this.ownerFilter();
    const source = this.sourceFilter();
    const cause = this.causeFilter();
    const scopeType = this.scopeTypeFilter();
    return this.facetBaseItems().filter((item) =>
      (priority === null || item.priority === priority)
      && this.matchesOperator(item, operator)
      && (!owner || item.messages.some((action) => action.ownerRef === owner))
      && (!source || item.source.name === source)
      && (!cause || item.alertCause === cause)
      && (!scopeType || item.messages.some((action) => action.scopeType === scopeType))
    );
  });

  protected readonly priorityFacetItems = computed(() => {
    const operator = this.operatorFilter();
    const owner = this.ownerFilter();
    const source = this.sourceFilter();
    const cause = this.causeFilter();
    const scopeType = this.scopeTypeFilter();
    const perspectiveCombination = this.perspectiveCombinationFilter();
    return this.facetBaseItems().filter((item) =>
      this.matchesOperator(item, operator)
      && (!owner || item.messages.some((action) => action.ownerRef === owner))
      && (!source || item.source.name === source)
      && (!cause || item.alertCause === cause)
      && (!scopeType || item.messages.some((action) => action.scopeType === scopeType))
      && this.matchesPerspective(item, perspectiveCombination)
    );
  });

  protected readonly ownerFacetItems = computed(() => {
    const priority = this.priorityFilter();
    const operator = this.operatorFilter();
    const source = this.sourceFilter();
    const cause = this.causeFilter();
    const scopeType = this.scopeTypeFilter();
    const perspectiveCombination = this.perspectiveCombinationFilter();
    return this.facetBaseItems().filter((item) =>
      (priority === null || item.priority === priority)
      && this.matchesOperator(item, operator)
      && (!source || item.source.name === source)
      && (!cause || item.alertCause === cause)
      && (!scopeType || item.messages.some((action) => action.scopeType === scopeType))
      && this.matchesPerspective(item, perspectiveCombination)
    );
  });

  protected readonly sourceFacetItems = computed(() => {
    const priority = this.priorityFilter();
    const operator = this.operatorFilter();
    const owner = this.ownerFilter();
    const cause = this.causeFilter();
    const scopeType = this.scopeTypeFilter();
    const perspectiveCombination = this.perspectiveCombinationFilter();
    return this.facetBaseItems().filter((item) =>
      (priority === null || item.priority === priority)
      && this.matchesOperator(item, operator)
      && (!owner || item.messages.some((action) => action.ownerRef === owner))
      && (!cause || item.alertCause === cause)
      && (!scopeType || item.messages.some((action) => action.scopeType === scopeType))
      && this.matchesPerspective(item, perspectiveCombination)
    );
  });

  protected readonly priorityOptions = computed(() => {
    const counts = new Map<number, number>();
    for (const item of this.priorityFacetItems()) {
      counts.set(item.priority, (counts.get(item.priority) ?? 0) + 1);
    }

    return [...counts.entries()]
      .map(([priority, situationCount]) => ({ priority, situationCount }))
      .sort((left, right) => left.priority - right.priority);
  });

  protected readonly operatorOptions = computed(() => {
    const counts = new Map<string, number>();
    const language = this.language();
    for (const item of this.operatorFacetItems()) {
      for (const operator of new Set(item.affectedOperatorRefs)) {
        counts.set(operator, (counts.get(operator) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .map(([ref, situationCount]) => ({
        ref,
        label: this.businessOrganisations.displayName(ref, language),
        situationCount
      }))
      .sort((left, right) => left.label.localeCompare(right.label, language));
  });

  protected readonly operatorFacetSituationCount = computed(() =>
    this.operatorFacetItems().filter((item) => item.affectedOperatorRefs.length > 0).length
  );

  protected readonly noLineOperatorSituationCount = computed(() =>
    this.operatorFacetItems().filter((item) => item.affectedOperatorRefs.length === 0).length
  );

  protected readonly lineOperatorChoices = computed(() => [
    { ref: '', label: 'All line operators', situationCount: this.operatorFacetSituationCount() },
    {
      ref: this.noLineOperatorValue,
      label: 'No line operator',
      situationCount: this.noLineOperatorSituationCount()
    },
    ...this.operatorOptions()
  ]);

  protected readonly ownerOptions = computed(() => {
    const counts = new Map<string, number>();
    const language = this.language();
    for (const item of this.ownerFacetItems()) {
      for (const owner of new Set(item.messages.map((action) => action.ownerRef))) {
        counts.set(owner, (counts.get(owner) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .map(([ref, situationCount]) => ({
        ref,
        label: this.businessOrganisations.displayName(ref, language),
        situationCount
      }))
      .sort((left, right) => left.label.localeCompare(right.label, language));
  });

  protected readonly actionOwnerChoices = computed(() => {
    const options = [
      { ref: '', label: 'All action owners', situationCount: this.ownerFacetItems().length },
      ...this.ownerOptions()
    ];
    const selectedOwner = this.ownerFilter();
    if (selectedOwner && !options.some((option) => option.ref === selectedOwner)) {
      options.push({
        ref: selectedOwner,
        label: this.businessOrganisations.displayName(selectedOwner, this.language()),
        situationCount: 0
      });
    }
    return options;
  });

  protected readonly sourceOptions = computed(() => {
    const counts = new Map<string, number>();
    for (const item of this.sourceFacetItems()) {
      counts.set(item.source.name, (counts.get(item.source.name) ?? 0) + 1);
    }

    return [...counts.entries()]
      .map(([name, situationCount]) => ({ name, situationCount }))
      .sort((left, right) => left.name.localeCompare(right.name));
  });

  protected readonly causeOptions = computed(() => {
    const counts = new Map<string, number>();
    for (const item of this.causeFacetItems()) {
      counts.set(item.alertCause, (counts.get(item.alertCause) ?? 0) + 1);
    }

    return [...counts.entries()]
      .map(([cause, situationCount]) => ({ cause, situationCount }))
      .sort((left, right) => left.cause.localeCompare(right.cause));
  });

  protected readonly scopeTypeOptions = computed(() => {
    const counts = new Map<string, number>();
    for (const item of this.scopeTypeFacetItems()) {
      for (const scopeType of new Set(item.messages.map((action) => action.scopeType))) {
        counts.set(scopeType, (counts.get(scopeType) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .map(([scopeType, situationCount]) => ({ scopeType, situationCount }))
      .sort((left, right) => left.scopeType.localeCompare(right.scopeType));
  });

  protected readonly perspectiveOptions = computed(() => {
    const counts = new Map<string, number>();
    for (const item of this.perspectiveCombinationFacetItems()) {
      // Count each situation once, even if several actions use the perspective.
      for (const perspective of new Set(item.messages.flatMap((action) => action.perspectives))) {
        counts.set(perspective, (counts.get(perspective) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([perspective, situationCount]) => ({ perspective, situationCount }))
      .sort((left, right) => left.perspective.localeCompare(right.perspective));
  });

  protected readonly perspectiveCombinationOptions = computed(() => {
    const counts = new Map<string, number>();
    for (const item of this.perspectiveCombinationFacetItems()) {
      const combinations = new Set(
        item.messages.map((action) => this.perspectiveCombinationKey(action))
      );
      for (const combination of combinations) {
        counts.set(combination, (counts.get(combination) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .map(([combination, situationCount]) => ({
        combination,
        label: this.perspectiveCombinationLabel(combination),
        situationCount
      }))
      .sort((left, right) => left.label.localeCompare(right.label));
  });

  protected readonly filteredItems = computed(() => {
    const priority = this.priorityFilter();
    const operator = this.operatorFilter();
    const owner = this.ownerFilter();
    const source = this.sourceFilter();
    const cause = this.causeFilter();
    const scopeType = this.scopeTypeFilter();
    const perspectiveCombination = this.perspectiveCombinationFilter();
    return this.facetBaseItems().filter((item) =>
      (priority === null || item.priority === priority)
      && this.matchesOperator(item, operator)
      && (!owner || item.messages.some((action) => action.ownerRef === owner))
      && (!source || item.source.name === source)
      && (!cause || item.alertCause === cause)
      && (!scopeType || item.messages.some((action) => action.scopeType === scopeType))
      && this.matchesPerspective(item, perspectiveCombination)
    );
  });

  protected readonly timeline = computed<TimelineView>(() => {
    const hourMs = 60 * 60 * 1000;
    const gridHours = this.timelineGridHours();
    const gridMs = gridHours * hourMs;
    const validItems = this.filteredItems()
      .map((item) => ({
        item,
        periods: item.validityPeriods.filter((period) =>
          period.isChronologicallyValid
          && Number.isFinite(period.start.getTime())
          && Number.isFinite(period.end.getTime()))
      }))
      .filter(({ periods }) => periods.length > 0);

    if (validItems.length === 0) {
      return {
        start: undefined,
        end: undefined,
        width: 0,
        excludedCount: 0,
        hours: [],
        rows: []
      };
    }

    const nowMs = this.now().getTime();
    const startMs = nowMs - gridMs;
    const endMs = startMs + TIMELINE_MAX_HOURS * hourMs;
    const width = (TIMELINE_MAX_HOURS / gridHours) * TIMELINE_GRID_CELL_WIDTH;
    const firstGridBoundary = this.nextTimelineGridBoundary(new Date(startMs), gridHours);
    const hours: TimelineHour[] = [{
      key: `start:${new Date(startMs).toISOString()}`,
      left: 0,
      time: this.formatTimelineHour(new Date(startMs)),
      date: this.formatTimelineDate(new Date(startMs))
    }];
    for (let date = firstGridBoundary; date.getTime() < endMs;) {
      hours.push({
        key: date.toISOString(),
        left: ((date.getTime() - startMs) / gridMs) * TIMELINE_GRID_CELL_WIDTH,
        time: this.formatTimelineHour(date),
        date: date.getHours() === 0 ? this.formatTimelineDate(date) : undefined
      });
      const next = new Date(date);
      next.setHours(next.getHours() + gridHours);
      date = next;
    }
    const rows = validItems.map(({ item, periods }) => ({
      item,
      blocks: periods
        .map((period, index) => ({ period, index }))
        .filter(({ period }) => period.end.getTime() > startMs && period.start.getTime() < endMs)
        .map(({ period, index }) => {
          const visibleStart = Math.max(period.start.getTime(), startMs);
          const visibleEnd = Math.min(period.end.getTime(), endMs);
          return {
            key: `${item.id}:${index}:${period.start.toISOString()}`,
            left: ((visibleStart - startMs) / gridMs) * TIMELINE_GRID_CELL_WIDTH,
            width: Math.max(
              ((visibleEnd - visibleStart) / gridMs) * TIMELINE_GRID_CELL_WIDTH,
              3
            ),
            label: this.formatInterval(period),
            isPast: period.end.getTime() < nowMs
          };
        })
    })).filter(({ blocks }) => blocks.length > 0);

    return {
      start: new Date(startMs),
      end: new Date(endMs),
      width,
      excludedCount: validItems.length - rows.length,
      hours,
      rows
    };
  });

  protected readonly timelineNowLeft = computed(() => {
    const timeline = this.timeline();
    if (!timeline.start || !timeline.end) return undefined;
    const now = this.now();
    if (now < timeline.start || now > timeline.end) return undefined;
    return ((now.getTime() - timeline.start.getTime())
      / (this.timelineGridHours() * 60 * 60 * 1000)) * TIMELINE_GRID_CELL_WIDTH;
  });

  protected readonly resultRows = computed<SituationResultRow[]>(() =>
    this.filteredItems().map((situation) => ({
      kind: 'situation' as const,
      key: `situation:${this.store.key(situation)}`,
      situation
    }))
  );

  protected readonly selectedActionView = computed(() => {
    const selection = this.selectedAction();
    if (!selection) return undefined;
    const situation = this.store.items().find((item) => item.id === selection.parentId && item.version === selection.parentVersion);
    const action = situation?.messages[selection.actionIndex];
    return situation && action?.actionRef === selection.actionRef
      ? { situation, action }
      : undefined;
  });

  protected readonly detailMessages = computed(() => {
    const selectedAction = this.selectedActionView();
    return selectedAction ? [selectedAction.action] : (this.store.selected()?.messages ?? []);
  });

  protected readonly affectedJourneysToday = computed(() => {
    const item = this.store.selected();
    if (!item) return [];
    const today = this.formatDateKey(this.now());
    return item.affectedJourneys.filter((journey) => journey.dataFrameRef === today);
  });

  protected readonly affectedJourneysOtherDates = computed(() => {
    const item = this.store.selected();
    if (!item) return [];
    const today = this.formatDateKey(this.now());
    return item.affectedJourneys.filter((journey) => journey.dataFrameRef !== today);
  });

  private readonly synchronizeFilteredSelection = effect(() => {
    const items = this.viewMode() === 'timeline'
      ? this.timeline().rows.map((row) => row.item)
      : this.filteredItems();
    const selectedId = this.store.selectedId();
    if (selectedId && items.some((item) => item.id === selectedId
      && item.version === this.store.selectedVersion())) return;

    this.store.select(items[0]?.id ?? null, items[0]?.version);
    this.selectedAction.set(null);
  });

  public constructor() {
    const clock = setInterval(() => this.now.set(new Date()), 60_000);
    this.destroyRef.onDestroy(() => {
      clearInterval(clock);
      this.streamSubscription?.unsubscribe();
    });
  }

  public ngOnInit(): void {
    this.parseFeed();
    void this.businessOrganisations.load();
  }

  protected parseFeed(): void {
    this.streamSubscription?.unsubscribe();
    this.store.reset();
    this.activeView.set('messages');
    this.selectedAction.set(null);
    this.parseState.set({
      status: 'loading',
      situationCount: 0,
      invalidSituationCount: 0,
      validationIssueCount: 0
    });

    this.streamSubscription = this.siriSxStream
      .streamSituations(undefined, this.stage(), MAX_SITUATIONS)
      .subscribe({
      next: (event) => {
        if (event.type === 'situation') {
          this.store.enqueue(event.situation, event.xml);
          this.parseState.update((state) => ({
            status: 'loading',
            situationCount: event.index,
            invalidSituationCount: state.invalidSituationCount ?? 0,
            validationIssueCount:
              (state.validationIssueCount ?? 0) + event.situation.validationIssues.length
          }));
        } else if (event.type === 'invalid-situation') {
          this.parseState.update((state) => ({
            ...state,
            status: 'loading',
            situationCount: event.invalid.index,
            invalidSituationCount: (state.invalidSituationCount ?? 0) + 1
          }));
        } else {
          this.store.flush();
          this.parseState.update((state) => ({
            status: 'success',
            situationCount: event.validCount,
            invalidSituationCount: event.invalidCount,
            validationIssueCount: state.validationIssueCount ?? 0
          }));
        }
      },
      error: (error: unknown) => {
        this.store.flush();
        this.parseState.set({
          status: 'error',
          message: error instanceof Error ? error.message : 'Unable to parse the SIRI-SX response.'
        });
      }
      });
  }

  protected updateStage(stage: SiriSxStage): void {
    if (stage === this.stage()) {
      return;
    }
    this.stage.set(stage);
    this.parseFeed();
  }

  protected toggleFilters(): void {
    this.filtersExpanded.update((expanded) => !expanded);
    afterNextRender(() => this.messageViewport()?.checkViewportSize(), { injector: this.injector });
  }

  protected toggleXml(): void {
    this.showXml.update((visible) => !visible);
    afterNextRender(() => this.messageViewport()?.checkViewportSize(), { injector: this.injector });
  }

  protected updateSearch(event: Event): void {
    this.searchTerm.set((event.target as HTMLInputElement).value);
    this.reconcileFacetSelections();
  }

  protected updateLanguage(event: Event): void {
    this.language.set((event.target as HTMLSelectElement).value as SupportedLanguage);
  }

  protected updateMessageSize(event: Event): void {
    this.messageSize.set((event.target as HTMLSelectElement).value as TextContentSize);
  }

  protected updateTimelineGridHours(event: Event): void {
    const hours = Number((event.target as HTMLSelectElement).value);
    if (TIMELINE_GRID_OPTIONS.some((option) => option.hours === hours)) {
      this.timelineGridHours.set(hours);
    }
  }

  protected updateOperator(ref: string): void {
    this.operatorFilter.set(ref);
    this.reconcileFacetSelections();
  }

  protected updateOwner(ref: string): void {
    this.ownerFilter.set(ref);
    this.reconcileFacetSelections();
  }

  protected updateSource(event: Event): void {
    this.sourceFilter.set((event.target as HTMLSelectElement).value);
    this.reconcileFacetSelections();
  }

  protected updatePriority(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.priorityFilter.set(value === '' ? null : Number(value));
    this.reconcileFacetSelections();
  }

  protected updateCause(event: Event): void {
    this.causeFilter.set((event.target as HTMLSelectElement).value);
    this.reconcileFacetSelections();
  }

  protected updateScopeType(event: Event): void {
    this.scopeTypeFilter.set((event.target as HTMLSelectElement).value);
    this.reconcileFacetSelections();
  }

  protected updatePerspectiveCombination(event: Event): void {
    this.perspectiveCombinationFilter.set((event.target as HTMLSelectElement).value);
    this.reconcileFacetSelections();
  }

  protected updateValidationIssuesOnly(event: Event): void {
    this.validationIssuesOnly.set((event.target as HTMLInputElement).checked);
    this.reconcileFacetSelections();
  }

  protected updateActiveNowOnly(event: Event): void {
    this.activeNowOnly.set((event.target as HTMLInputElement).checked);
    this.reconcileFacetSelections();
  }

  protected updateUnplannedOnly(event: Event): void {
    this.unplannedOnly.set((event.target as HTMLInputElement).checked);
    this.reconcileFacetSelections();
  }

  private matchesOperator(item: PtSituationListItem, operator: string): boolean {
    if (!operator) return true;
    return operator === this.noLineOperatorValue
      ? item.affectedOperatorRefs.length === 0
      : item.affectedOperatorRefs.includes(operator);
  }

  private reconcileFacetSelections(): void {
    for (let pass = 0; pass < 3; pass += 1) {
      let changed = false;
      const priority = this.priorityFilter();
      if (priority !== null
        && !this.priorityOptions().some((option) => option.priority === priority)) {
        this.priorityFilter.set(null);
        changed = true;
      }

      const operator = this.operatorFilter();
      if (operator && (operator === this.noLineOperatorValue
        ? this.noLineOperatorSituationCount() === 0
        : !this.operatorOptions().some((option) => option.ref === operator))) {
        this.operatorFilter.set('');
        changed = true;
      }

      const owner = this.ownerFilter();
      if (owner && owner !== this.initialOwner() && !this.ownerOptions().some((option) => option.ref === owner)) {
        this.ownerFilter.set('');
        changed = true;
      }

      const source = this.sourceFilter();
      if (source && !this.sourceOptions().some((option) => option.name === source)) {
        this.sourceFilter.set('');
        changed = true;
      }

      const cause = this.causeFilter();
      if (cause && !this.causeOptions().some((option) => option.cause === cause)) {
        this.causeFilter.set('');
        changed = true;
      }

      const scopeType = this.scopeTypeFilter();
      if (scopeType
        && !this.scopeTypeOptions().some((option) => option.scopeType === scopeType)) {
        this.scopeTypeFilter.set('');
        changed = true;
      }

      const perspectiveCombination = this.perspectiveCombinationFilter();
      if (perspectiveCombination
        && !this.perspectiveCombinationOptions().some((option) =>
          option.combination === perspectiveCombination)
        && !this.perspectiveOptions().some((option) =>
          `contains:${option.perspective}` === perspectiveCombination)) {
        this.perspectiveCombinationFilter.set('');
        changed = true;
      }

      if (!changed) return;
    }
  }

  protected operatorName(sboid: string): string {
    return this.businessOrganisations.displayName(sboid, this.language());
  }

  protected operatorAtlasUrl(sboid: string): string {
    return `https://atlas.app.sbb.ch/business-organisation-directory/business-organisations/${sboid}`;
  }

  protected operatorCodes(item: PtSituationListItem): string {
    return item.affectedOperatorRefs
      .map((sboid) => this.businessOrganisations.shortName(sboid, this.language()))
      .filter((value, index, values) => values.indexOf(value) === index)
      .join(', ');
  }

  protected actionOwnerCode(action: PassengerMessageView): string {
    return this.businessOrganisations.shortName(action.ownerRef, this.language());
  }

  protected actionOwnerRefs(item: PtSituationListItem): readonly string[] {
    return item.messages
      .map((action) => action.ownerRef)
      .filter((owner, index, owners) => owners.indexOf(owner) === index);
  }

  protected ownerMessagesPreviewUrl(owner: string): string {
    const url = new URL('.', document.baseURI);
    const query = new URLSearchParams({ owner });
    if (this.stage() === 'int') {
      query.set('stage', 'int');
    }
    if (this.language() !== 'de') {
      query.set('lang', this.language());
    }
    if (this.messageSize() !== 'large') {
      query.set('text_size', this.messageSize());
    }
    url.search = query.toString();
    return url.toString();
  }

  protected select(item: PtSituationListItem): void {
    this.store.select(item.id, item.version);
    this.selectedAction.set(null);
  }

  protected selectTimelineRow(item: PtSituationListItem, event: MouseEvent): void {
    this.select(item);

    const label = event.currentTarget as HTMLElement;
    const track = label.nextElementSibling as HTMLElement | null;
    const firstBlock = track?.querySelector<HTMLElement>('.timeline-block');
    const scroller = label.closest<HTMLElement>('.timeline-scroll');
    if (!firstBlock || !scroller) return;

    const blockBounds = firstBlock.getBoundingClientRect();
    const scrollerBounds = scroller.getBoundingClientRect();
    const visibleLeft = scrollerBounds.left + label.offsetWidth;
    if (blockBounds.left >= visibleLeft && blockBounds.right <= scrollerBounds.right) return;

    const twoHourLead = (2 / this.timelineGridHours()) * TIMELINE_GRID_CELL_WIDTH;
    const desiredLeft = Math.max(0, firstBlock.offsetLeft - twoHourLead);
    const precedingGridLine = this.timeline().hours
      .filter((hour) => hour.left <= desiredLeft)
      .at(-1)?.left ?? 0;

    scroller.scrollTo({
      left: precedingGridLine,
      behavior: 'smooth'
    });
  }

  protected selectAction(row: PublishingActionResultRow): void {
    this.store.select(row.parentId, row.situation.version);
    this.selectedAction.set({
      parentId: row.parentId,
      parentVersion: row.situation.version,
      actionRef: row.action.actionRef,
      actionIndex: row.actionIndex
    });
  }

  protected summary(item: PtSituationListItem): string {
    return item.summary(this.language());
  }

  protected description(item: PtSituationListItem): string | undefined {
    return item.description(this.language());
  }

  protected localized(text: LocalizedText | undefined): string | undefined {
    return text ? localizedValue(text, this.language()) : undefined;
  }

  protected infoLinkLabel(link: InfoLink): string {
    return (this.localized(link.labels) ?? link.uri).replace(/<[^>]*>/g, '').trim();
  }

  protected messageContent(
    message: PassengerMessageView,
    size: TextContentSize
  ): PassengerTextContent | undefined {
    return message.content[size];
  }

  protected actionSummary(action: PassengerMessageView): string {
    for (const size of ['medium', 'small', 'large'] as const) {
      const summary = action.content[size]?.summary;
      const value = summary ? localizedValue(summary, this.language()) : undefined;
      if (value) return value;
    }
    return action.actionRef;
  }

  private matchesPerspective(item: PtSituationListItem, filter: string): boolean {
    if (!filter) return true;
    if (filter.startsWith('contains:')) {
      const perspective = filter.slice('contains:'.length);
      return item.messages.some((action) => action.perspectives.includes(perspective));
    }
    return item.messages.some((action) => this.perspectiveCombinationKey(action) === filter);
  }

  protected perspectiveCombinationKey(action: PassengerMessageView): string {
    return [...new Set(action.perspectives)].sort().join('|');
  }

  protected perspectiveCombinationLabel(combination: string): string {
    return combination.split('|').join(' + ');
  }

  protected situationPerspectives(item: PtSituationListItem): string {
    return [...new Set(item.messages.flatMap((action) => action.perspectives))].join(' · ');
  }

  protected isActionSelected(row: PublishingActionResultRow): boolean {
    const selected = this.selectedAction();
    return selected?.parentId === row.parentId
      && selected.parentVersion === row.situation.version
      && selected.actionRef === row.action.actionRef
      && selected.actionIndex === row.actionIndex;
  }

  protected temporalStatus(item: PtSituationListItem): SituationTemporalStatus {
    return item.temporalStatus(this.now());
  }

  protected temporalStatusLabel(status: SituationTemporalStatus): string {
    if (status === 'active') return 'Active now';
    if (status === 'upcoming') return 'Upcoming';
    if (status === 'expired') return 'Expired';
    return 'Invalid validity';
  }

  protected formatPeriod(periods: readonly { start: Date; end: Date }[]): string {
    if (periods.length === 0) return 'No period';
    const start = periods.reduce((value, period) => period.start < value ? period.start : value, periods[0].start);
    const end = periods.reduce((value, period) => period.end > value ? period.end : value, periods[0].end);
    return `${this.formatDateTime(start)} – ${this.formatDateTime(end)}`;
  }

  protected formatInterval(period: { start: Date; end: Date }): string {
    return `${this.formatDateTime(period.start)} – ${this.formatDateTime(period.end)}`;
  }

  protected affectedJourneyTripUrl(journey: AffectedJourneyView): string {
    const parameters = new URLSearchParams({
      from: journey.originRef,
      to: journey.destinationRef,
      trip_datetime: this.formatDateTime(journey.originAimedDepartureTime),
      lang: this.language(),
      do_search: 'yes'
    });
    return `https://opentdatach.github.io/ojp-demo-app/search?${parameters.toString()}`;
  }

  protected affectedJourneyDetailsUrl(journey: AffectedJourneyView): string {
    const parameters = new URLSearchParams({
      ref: journey.journeyRef,
      day: journey.dataFrameRef
    });
    return `https://opentdatach.github.io/ojp-demo-app/trip?${parameters.toString()}`;
  }

  protected affectedStopBoardUrl(stop: AffectedStopView, item: PtSituationListItem): string {
    const parameters = new URLSearchParams({
      stop_id: stop.ref,
      day: this.affectedObjectDay(item)
    });
    return `https://opentdatach.github.io/ojp-demo-app/board?${parameters.toString()}`;
  }

  protected affectedLineLinkState(
    item: PtSituationListItem,
    line: AffectedLineView
  ): AffectedLineLinkState | undefined {
    return this.affectedLineLinkStates().get(this.affectedLineKey(item, line));
  }

  protected async buildAffectedLineLink(
    item: PtSituationListItem,
    line: AffectedLineView
  ): Promise<void> {
    const key = this.affectedLineKey(item, line);
    this.setAffectedLineLinkState(key, { status: 'loading' });
    try {
      const url = await this.affectedLineLinks.build(
        line,
        item,
        this.affectedObjectDay(item),
        this.language(),
        this.now()
      );
      this.setAffectedLineLinkState(key, { status: 'ready', url });
    } catch (error: unknown) {
      this.setAffectedLineLinkState(key, {
        status: 'error',
        message: error instanceof Error ? error.message : 'Unable to build the OJP link.'
      });
    }
  }

  private affectedLineKey(item: PtSituationListItem, line: AffectedLineView): string {
    return `${item.id}|${line.key}`;
  }

  private setAffectedLineLinkState(key: string, state: AffectedLineLinkState): void {
    this.affectedLineLinkStates.update((states) => {
      const updated = new Map(states);
      updated.set(key, state);
      return updated;
    });
  }

  private affectedObjectDay(item: PtSituationListItem): string {
    const now = this.now();
    const active = item.validityPeriods.find((period) => period.start <= now && now <= period.end);
    if (active) return this.formatDateKey(now);

    const next = item.validityPeriods.find((period) => period.start > now);
    const period = next ?? item.validityPeriods.at(-1);
    return this.formatDateKey(period?.start ?? now);
  }

  protected formatDateTime(date: Date): string {
    return `${this.formatDateKey(date)}`
      + ` ${this.datePart(date.getHours())}:${this.datePart(date.getMinutes())}`;
  }

  protected formatDate(date: Date): string {
    return this.formatDateKey(date);
  }

  private formatTimelineHour(date: Date): string {
    return `${this.datePart(date.getHours())}:${this.datePart(date.getMinutes())}`;
  }

  private formatTimelineDate(date: Date): string {
    return new Intl.DateTimeFormat(this.language(), {
      weekday: 'short',
      day: '2-digit',
      month: 'short'
    }).format(date);
  }

  private nextTimelineGridBoundary(date: Date, gridHours: number): Date {
    const boundary = new Date(date);
    const remainder = boundary.getHours() % gridHours;
    boundary.setMinutes(0, 0, 0);
    boundary.setHours(boundary.getHours() + (remainder === 0 ? gridHours : gridHours - remainder));
    return boundary;
  }

  private formatDateKey(date: Date): string {
    return `${date.getFullYear()}-${this.datePart(date.getMonth() + 1)}-${this.datePart(date.getDate())}`;
  }

  private datePart(value: number): string {
    return value.toString().padStart(2, '0');
  }

  protected sharedValidityTime(
    periods: readonly { start: Date; end: Date }[]
  ): string | undefined {
    if (periods.length < 2) return undefined;
    const time = (date: Date): string => date.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    });
    const start = time(periods[0].start);
    const end = time(periods[0].end);
    const isDailySequence = periods.every((period, index) => {
      if (index === 0) return true;
      const expected = new Date(periods[index - 1].start);
      expected.setDate(expected.getDate() + 1);
      return period.start.getFullYear() === expected.getFullYear()
        && period.start.getMonth() === expected.getMonth()
        && period.start.getDate() === expected.getDate();
    });
    return isDailySequence
      && periods.every((period) => time(period.start) === start && time(period.end) === end)
      ? `${start}–${end}`
      : undefined;
  }

  protected readonly trackItem = (_index: number, item: PtSituationListItem): string => this.store.key(item);
  protected readonly trackResultRow = (_index: number, row: SituationResultRow): string => row.key;
}

interface SituationParentResultRow {
  kind: 'situation';
  key: string;
  situation: PtSituationListItem;
}

interface PublishingActionResultRow {
  kind: 'publishing-action';
  key: string;
  parentId: string;
  situation: PtSituationListItem;
  action: PassengerMessageView;
  actionIndex: number;
}

type SituationResultRow = SituationParentResultRow | PublishingActionResultRow;

interface ActionSelection {
  parentId: string;
  parentVersion: number;
  actionRef: string;
  actionIndex: number;
}

interface ParseState {
  status: 'idle' | 'loading' | 'success' | 'error';
  situationCount?: number;
  invalidSituationCount?: number;
  validationIssueCount?: number;
  message?: string;
}

interface TimelineView {
  start: Date | undefined;
  end: Date | undefined;
  width: number;
  excludedCount: number;
  hours: readonly TimelineHour[];
  rows: readonly TimelineRow[];
}

interface TimelineHour {
  key: string;
  left: number;
  time: string;
  date: string | undefined;
}

interface TimelineRow {
  item: PtSituationListItem;
  blocks: readonly TimelineBlock[];
}

interface TimelineBlock {
  key: string;
  left: number;
  width: number;
  label: string;
  isPast: boolean;
}

type AffectedLineLinkState =
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'error'; message: string };

interface AppBuildInfo {
  commit: string;
  builtAt: string;
}

function formatBuildTime(timestamp: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Zurich',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short'
  }).formatToParts(new Date(timestamp));
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find(candidate => candidate.type === type)?.value ?? '';

  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')} ${part('timeZoneName')}`;
}

function readBuildInfo(): AppBuildInfo | undefined {
  const value = window.__SIRI_SX_BUILD_INFO__;
  return value?.commit && value.builtAt ? value : undefined;
}

declare global {
  interface Window {
    __SIRI_SX_BUILD_INFO__?: AppBuildInfo;
  }
}
