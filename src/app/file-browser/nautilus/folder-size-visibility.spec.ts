import { TestBed } from '@angular/core/testing';
import { it, expect, vi } from 'vitest';
import { folderSizeVisibility } from './folder-size-visibility';

it('starts suspended in a hidden window and resumes only while visible', () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  try {
    const visible = TestBed.runInInjectionContext(folderSizeVisibility);
    expect(visible()).toBe(false);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(visible()).toBe(true);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(visible()).toBe(false);
  } finally {
    hidden.mockRestore();
  }
});
