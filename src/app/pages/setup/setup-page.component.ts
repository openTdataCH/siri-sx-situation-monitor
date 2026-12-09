import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { map } from 'rxjs';

import { AppComponent } from '../../app.component';

@Component({
  selector: 'app-setup-page',
  imports: [AppComponent],
  template: '<app-siri-sx-browser [initialOwner]="ownerFromUrl()" />',
  styles: ':host { display: block; min-height: 100vh; }',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SetupPageComponent {
  protected readonly ownerFromUrl = toSignal(
    inject(ActivatedRoute).queryParamMap.pipe(map((params) => params.get('owner')?.trim() ?? '')),
    { requireSync: true }
  );
}
