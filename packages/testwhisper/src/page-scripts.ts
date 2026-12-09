/**
 * Functions that run INSIDE the web page. They must not use anything from outside themselves.
 */

export type ElementInfo = { name: string; sendsForm: boolean };

/** The name a user would call each button or link, and whether clicking it sends a form. */
export function describeElements(elements: Element[]): ElementInfo[] {
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  return elements.map((element) => {
    const name =
      clean((element as HTMLElement).innerText) ||
      clean(element.getAttribute('aria-label')) ||
      clean(element instanceof HTMLInputElement ? element.value : '') ||
      clean(element.getAttribute('title')) ||
      clean(element.querySelector('img[alt]')?.getAttribute('alt'));
    const button = element.closest('button, input') ?? element.querySelector('button, input');
    const sendsForm =
      (button instanceof HTMLButtonElement || button instanceof HTMLInputElement) &&
      button.form !== null &&
      ['submit', 'image'].includes(button.type);
    return { name, sendsForm };
  });
}

/** What would happen if Enter or Space were pressed now. */
export function describeFocus(): { name: string; inForm: boolean } {
  const active = document.activeElement as HTMLElement | null;
  const form = active?.closest('form');
  const button = active?.matches('button, a, [role="button"], input[type="submit"], input[type="button"]')
    ? active
    : form?.querySelector<HTMLElement>('button:not([type="button"]):not([type="reset"]), input[type="submit"], input[type="image"]');
  const text = button ? button.innerText || button.getAttribute('aria-label') || (button as HTMLInputElement).value || '' : '';
  return { name: text.replace(/\s+/g, ' ').trim(), inForm: Boolean(form) };
}

/** Form fields with their label, type and choices. Typed values are left out, so they never reach the AI. */
export function describeFields(elements: Element[]) {
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  return elements.slice(0, 30).map((element) => {
    const field = element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    // Read the label without the text of the field inside it (a dropdown would add all its options)
    const label = field.labels?.[0]?.cloneNode(true) as HTMLElement | undefined;
    label?.querySelectorAll('select, textarea, input').forEach((child) => child.remove());
    return {
      field: clean(label?.textContent) || clean(field.getAttribute('aria-label')) || clean(field.getAttribute('placeholder')),
      type: field.type,
      ...(field instanceof HTMLSelectElement && { options: [...field.options].slice(0, 30).map((option) => clean(option.label)) }),
      ...(['checkbox', 'radio'].includes(field.type) && { checked: (field as HTMLInputElement).checked }),
    };
  });
}
