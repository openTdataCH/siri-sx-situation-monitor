import { provideHttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { EMPTY } from 'rxjs';
import { AppComponent } from './app.component';
import { routes } from './app.routes';
import { BusinessOrganisationService } from './business-organisations';
import { PtSituation } from './siri-sx/models';
import { situationXml } from './siri-sx/models/situation-test-fixture';
import { PtSituationStore, SiriSxStreamService } from './siri-sx/services';

describe('AppComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideHttpClient(),
        provideRouter(routes),
        {
          provide: SiriSxStreamService,
          useValue: {
            invalidSituations: signal([]).asReadonly(),
            streamSituations: () => EMPTY
          }
        },
        {
          provide: BusinessOrganisationService,
          useValue: {
            load: () => Promise.resolve(),
            error: signal(undefined).asReadonly(),
            displayName: (sboid: string) => sboid,
            shortName: (sboid: string) => sboid
          }
        }
      ]
    }).compileComponents();
  });

  it('creates the app', () => {
    const fixture = TestBed.createComponent(AppComponent);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('renders the title', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.app-header h1')?.textContent).toContain('SIRI-SX Browser');
  });

  it('filters setup by the action owner from the URL as the feed loads', async () => {
    const ownerRef = 'ch:1:sboid:100104';
    const harness = await RouterTestingHarness.create(`/setup?owner=${ownerRef}`);
    const page = harness.routeNativeElement!;
    const owner = page.querySelector('#filter-owner')!;
    const messageCount = () => page.querySelector('[aria-label="Situation messages"]')?.textContent;
    expect(owner.textContent).toContain(`${ownerRef} (0)`);

    const store = TestBed.inject(PtSituationStore);
    store.enqueue(PtSituation.initFromXml(situationXml('other-owner')));
    store.flush();
    harness.detectChanges();
    expect(owner.textContent).toContain(`${ownerRef} (0)`);
    expect(messageCount()).toContain('0 of 1 messages');

    store.enqueue(PtSituation.initFromXml(situationXml('requested-owner').replace('owner-1', ownerRef)));
    store.flush();
    harness.detectChanges();
    expect(owner.textContent).toContain(`${ownerRef} (1)`);
    expect(store.selected()?.id).toBe('requested-owner');
    expect(messageCount()).toContain('1 of 2 messages');

    await harness.navigateByUrl('/setup?owner=owner-1');
    expect(owner.textContent).toContain('owner-1 (1)');
    expect(store.selected()?.id).toBe('other-owner');
  });

  it('searches action owners independently of the line operator filter', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const store = TestBed.inject(PtSituationStore);
    store.enqueue(PtSituation.initFromXml(situationXml('first')));
    store.enqueue(PtSituation.initFromXml(situationXml('second').replace('owner-1', 'owner-2')));
    store.flush();
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    const owner = element.querySelector<HTMLButtonElement>('#filter-owner')!;
    expect(owner.textContent).toContain('All action owners (2)');
    owner.click();
    fixture.detectChanges();
    const search = element.querySelector<HTMLInputElement>('input[aria-controls="filter-owner-options"]')!;
    search.value = 'OWNER-2';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(element.querySelectorAll('#filter-owner-options [role="option"]')).toHaveSize(1);
    expect(search.getAttribute('aria-activedescendant')).toBe('filter-owner-option-0');
    expect(fixture.componentInstance['filteredItems']()).toHaveSize(2);

    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect(owner.textContent).toContain('owner-2 (1)');
    expect(fixture.componentInstance['filteredItems']().map((item) => item.id)).toEqual(['second']);
    expect(fixture.componentInstance['operatorFilter']()).toBe('');
  });

  it('renders RemarkContent for the selected passenger message size and language', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const xml = new DOMParser().parseFromString(situationXml(), 'application/xml');
    const mediumContent = Array.from(xml.querySelectorAll('TextualContent'))
      .find((content) => content.querySelector('TextualContentSize')?.textContent === 'M')!;
    mediumContent.insertAdjacentHTML('beforeend', `
      <RemarkContent>
        <Remark xml:lang="DE">Züge sind gut ausgelastet.</Remark>
        <Remark xml:lang="FR">Les trains sont très fréquentés.</Remark>
      </RemarkContent>
    `);
    const store = TestBed.inject(PtSituationStore);
    store.enqueue(PtSituation.initFromXml(new XMLSerializer().serializeToString(xml)));
    store.flush();
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    const passengerText = () => element.querySelector('.passenger-text')!.textContent;
    expect(passengerText()).not.toContain('Remark');

    const size = element.querySelector<HTMLSelectElement>('#filter-message-size')!;
    size.value = 'medium';
    size.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(passengerText()).toContain('Remark');
    expect(passengerText()).toContain('Züge sind gut ausgelastet.');

    const language = element.querySelector<HTMLSelectElement>('#filter-language')!;
    language.value = 'fr';
    language.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(passengerText()).toContain('Les trains sont très fréquentés.');
  });

  it('filters individual perspectives across combinations and retains exact matches', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const store = TestBed.inject(PtSituationStore);
    for (const [id, perspectives] of [
      ['stop-only', ['stopPoint']],
      ['combined', ['general', 'stopPoint', 'vehicleJourney']],
      ['general-only', ['general']],
      ['line-only', ['line']],
      ['no-perspective', []]
    ] as const) {
      const xml = situationXml(id).replace('<OwnerRef>',
        perspectives.map((perspective) => `<Perspective>${perspective}</Perspective>`).join('') + '<OwnerRef>');
      const document = new DOMParser().parseFromString(xml, 'application/xml');
      // Two matching actions must still contribute only one situation to counts.
      if (id === 'combined') {
        const action = document.querySelector('PublishingAction')!;
        action.parentNode!.appendChild(action.cloneNode(true));
      }
      store.enqueue(PtSituation.initFromXml(new XMLSerializer().serializeToString(document)));
    }
    store.flush();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const select = element.querySelector<HTMLSelectElement>('#filter-perspective')!;
    const choose = (value: string): string[] => {
      select.value = value;
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      return fixture.componentInstance['filteredItems']().map((item) => item.id);
    };
    expect(select.querySelector('option[value="contains:stopPoint"]')?.textContent)
      .toContain('Contains stopPoint (2)');
    expect(select.querySelector('option[value="contains:general"]')?.textContent)
      .toContain('Contains general (2)');
    expect(choose('contains:stopPoint')).toEqual(['stop-only', 'combined']);
    expect(select.value).toBe('contains:stopPoint');
    expect(choose('stopPoint')).toEqual(['stop-only']);
    expect(choose('general|stopPoint|vehicleJourney')).toEqual(['combined']);
    expect(choose('contains:vehicleJourney')).toEqual(['combined']);
    expect(choose('contains:general')).toEqual(['combined', 'general-only']);
    expect(choose('contains:line')).toEqual(['line-only']);
    expect(choose('')).toHaveSize(5);

    choose('contains:stopPoint');
    const search = element.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'general-only';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(select.value).toBe('');
    expect(fixture.componentInstance['filteredItems']().map((item) => item.id)).toEqual(['general-only']);
    expect(select.querySelector('option[value="contains:general"]')?.textContent)
      .toContain('Contains general (1)');
  });

  for (const viewMode of ['browser', 'timeline'] as const) {
    it(`shows the selected ID and version XML in ${viewMode}`, () => {
      const fixture = TestBed.createComponent(AppComponent);
      fixture.componentRef.setInput('viewMode', viewMode);
      fixture.detectChanges();
      const store = TestBed.inject(PtSituationStore);
      const now = new Date();
      const start = new Date(now.getTime() - 3600000).toISOString();
      const end = new Date(now.getTime() + 3600000).toISOString();
      for (const [id, version] of [['same-id', 1], ['same-id', 2], ['other-id', 1]] as const) {
        const xml = situationXml(id, version)
          .replaceAll('2026-09-04T08:00:00Z', start).replaceAll('2026-09-05T08:00:00Z', end);
        store.enqueue(PtSituation.initFromXml(xml), xml);
      }
      store.flush();
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      expect(element.querySelector('app-situation-xml')).toBeNull();
      const xmlCheckbox = element.querySelector<HTMLInputElement>('input[aria-controls="situation-xml-panel"]')!;
      xmlCheckbox.click();
      fixture.detectChanges();
      expect(element.querySelector('.situation-metadata')).not.toBeNull();
      expect(element.querySelector('.xml-pane')).not.toBeNull();
      expect(element.querySelector('.detail-pane app-situation-xml')).toBeNull();
      for (const item of store.items()) {
        store.select(item.id, item.version);
        fixture.detectChanges();
        const code = element.querySelector('app-situation-xml code')!.textContent!;
        const document = new DOMParser().parseFromString(code, 'application/xml');
        expect(document.querySelector('SituationNumber')?.textContent).toBe(item.id);
        expect(document.querySelector('Version')?.textContent).toBe(String(item.version));
      }
      // An action selection must retain its parent's complete XML.
      const parent = store.items()[1];
      (fixture.componentInstance as any).selectAction({
        parentId: parent.id, situation: parent, action: parent.messages[0], actionIndex: 0
      });
      fixture.detectChanges();
      expect(element.querySelector('.detail-header')?.textContent).toContain('Publishing action');
      expect(element.querySelector('app-situation-xml code')?.textContent).toContain('<Version>2</Version>');
      xmlCheckbox.click();
      fixture.detectChanges();
      expect(element.querySelector('.xml-pane')).toBeNull();
      expect(element.querySelector('.situation-metadata')).not.toBeNull();
      (fixture.componentInstance as any).updateStage('int');
      fixture.detectChanges();
      expect(store.items()).toEqual([]);
      expect(store.xmlFor(parent)).toBeUndefined();
      expect(element.querySelector('app-situation-xml')).toBeNull();
    });
  }

});
