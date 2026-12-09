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
      clean(element.querySelector('img[alt]')?.getAttribute('alt')) ||
      clean(element.querySelector('svg title')?.textContent) ||
      // Icon buttons often have only a test id
      clean(element.getAttribute('data-testid') ?? element.getAttribute('data-test') ?? element.getAttribute('data-qa'));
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

/** Everything that can find this element again, saved with each step: the backup locators. */
export type Target = { role?: string; name?: string; label?: string; placeholder?: string; testId?: string; id?: string; text?: string };

export function describeTarget(elements: Element[]): Target {
  const element = elements[0] as HTMLElement;
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 100) || undefined;
  const tag = element.tagName.toLowerCase();
  const type = (element.getAttribute('type') ?? '').toLowerCase();
  const role =
    element.getAttribute('role') ??
    (tag === 'a' && element.hasAttribute('href') ? 'link'
      : tag === 'button' || ['submit', 'button', 'reset'].includes(type) ? 'button'
      : type === 'checkbox' ? 'checkbox'
      : type === 'radio' ? 'radio'
      : tag === 'select' ? 'combobox'
      : tag === 'textarea' || (tag === 'input' && !['hidden', 'file'].includes(type)) ? 'textbox'
      : undefined);
  const field = element as HTMLInputElement;
  // The label without the text of the field inside it (a dropdown would add all its options)
  const labelCopy = field.labels?.[0]?.cloneNode(true) as HTMLElement | undefined;
  labelCopy?.querySelectorAll('select, textarea, input').forEach((child) => child.remove());
  const label = clean(labelCopy?.textContent) ?? clean(element.getAttribute('aria-label'));
  return {
    role,
    name: ['textbox', 'combobox', 'checkbox', 'radio'].includes(role ?? '') ? label : clean(element.innerText) ?? clean(element.getAttribute('aria-label')) ?? clean(field.value),
    label,
    placeholder: clean(element.getAttribute('placeholder')),
    testId: clean(element.getAttribute('data-testid') ?? element.getAttribute('data-test') ?? element.getAttribute('data-qa')),
    id: element.id && !/\d{3,}|[:_-][a-z0-9]{6,}$/i.test(element.id) ? element.id : undefined,
    text: ['input', 'select', 'textarea'].includes(tag) ? undefined : clean(element.innerText),
  };
}
