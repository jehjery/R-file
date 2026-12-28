import { Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { fromEvent, map } from 'rxjs';

// A hidden WebView can still report intersecting rows.
export function folderSizeVisibility(): Signal<boolean> {
  return toSignal(fromEvent(document, 'visibilitychange').pipe(map(() => !document.hidden)), {
    initialValue: !document.hidden,
  });
}
