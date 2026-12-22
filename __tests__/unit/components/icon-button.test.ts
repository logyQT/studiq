import {
  Button,
  IconButton,
  type IconButtonProps,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@studiq/ui';
import { ArrowLeft } from 'lucide-react';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

function tree(props: IconButtonProps): ReactElement {
  const node = IconButton(props);
  if (!isValidElement(node)) throw new Error('IconButton renders no element');
  return node;
}

interface ClickEvent {
  preventDefault: () => void;
  stopPropagation: () => void;
}

interface TriggerProps {
  asChild?: boolean;
  children?: ReactNode;
}

interface ContentProps {
  'aria-hidden'?: string;
  children?: ReactNode;
}

interface ButtonPropsForTest {
  'aria-label'?: string;
  'aria-disabled'?: boolean;
  asChild?: boolean;
  size?: string;
  variant?: string;
  type?: string;
  className?: string;
  onClick?: (event: ClickEvent) => void;
}

function parts(root: ReactElement) {
  if (root.type !== Tooltip) throw new Error('IconButton does not start at a Tooltip');
  if (!isValidElement<{ children?: ReactNode }>(root)) throw new Error('expected an element');
  const [trigger, content] = Children.toArray(root.props.children);
  if (!isValidElement<TriggerProps>(trigger) || trigger.type !== TooltipTrigger) {
    throw new Error('IconButton has no TooltipTrigger');
  }
  if (!isValidElement<ContentProps>(content) || content.type !== TooltipContent) {
    throw new Error('IconButton has no TooltipContent');
  }
  const button = trigger.props.children;
  if (!isValidElement<ButtonPropsForTest>(button) || button.type !== Button) {
    throw new Error('TooltipTrigger does not wrap a Button');
  }
  return {
    trigger: trigger.props,
    content: content.props,
    button: button.props,
  };
}

function clickEvent(): ClickEvent {
  return {
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

describe('IconButton', () => {
  it('uses the label as accessible name and default tooltip, hidden from the a11y tree', () => {
    const { trigger, content, button } = parts(
      tree({ label: 'Back', children: createElement(ArrowLeft) }),
    );

    expect(trigger.asChild).toBe(true);
    expect(content.children).toBe('Back');
    expect(content['aria-hidden']).toBe('true');
    expect(button).toMatchObject({
      'aria-label': 'Back',
      'aria-disabled': undefined,
      asChild: false,
      size: 'icon-sm',
      variant: 'ghost',
      type: 'button',
    });
  });

  it('keeps the accessible name when the tooltip says more', () => {
    const { content, button } = parts(
      tree({
        label: 'Open',
        tooltip: 'Open in the bank',
        children: createElement(ArrowLeft),
      }),
    );

    expect(content.children).toBe('Open in the bank');
    expect(button['aria-label']).toBe('Open');
  });

  it('stays focusable while disabled and swallows the click', () => {
    const onClick = vi.fn();
    const { button } = parts(
      tree({ label: 'Open', disabled: true, onClick, children: createElement(ArrowLeft) }),
    );
    const event = clickEvent();

    expect(button['aria-disabled']).toBe(true);
    expect(button.className).toContain('cursor-not-allowed');
    expect(button.className).toContain('opacity-50');
    button.onClick?.(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('runs the caller click while enabled', () => {
    const onClick = vi.fn();
    const { button } = parts(tree({ label: 'Open', onClick, children: createElement(ArrowLeft) }));
    const event = clickEvent();

    expect(button['aria-disabled']).toBeUndefined();
    button.onClick?.(event);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('composes with asChild so a link carries the name and the disabled guard', () => {
    const { button } = parts(
      tree({
        asChild: true,
        label: 'Back',
        disabled: true,
        children: createElement('a', { href: '/reports' }, 'Back'),
      }),
    );
    const event = clickEvent();

    expect(button.asChild).toBe(true);
    expect(button.type).toBeUndefined();
    expect(button['aria-label']).toBe('Back');
    expect(button['aria-disabled']).toBe(true);
    button.onClick?.(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });

  it('renders a named button or anchor without native disabled', () => {
    const buttonMarkup = renderToStaticMarkup(
      tree({ label: 'Send', children: createElement(ArrowLeft) }),
    );
    const linkMarkup = renderToStaticMarkup(
      tree({
        asChild: true,
        label: 'Back',
        disabled: true,
        children: createElement('a', { href: '/reports' }, 'Back'),
      }),
    );

    expect(buttonMarkup).toContain('<button');
    expect(buttonMarkup).toContain('type="button"');
    expect(buttonMarkup).toContain('aria-label="Send"');
    expect(buttonMarkup).not.toContain('disabled=""');
    expect(linkMarkup).toContain('<a');
    expect(linkMarkup).toContain('href="/reports"');
    expect(linkMarkup).toContain('aria-label="Back"');
    expect(linkMarkup).toContain('aria-disabled="true"');
    expect(linkMarkup).not.toContain('<button');
  });
});
