import { cn } from '../../utils';

type BrandMarkProps = {
  className?: string;
};

/**
 * The StudiQ mark, inline so the `S` can follow the app theme: `currentColor`
 * resolves to the surrounding text colour, while `/icon.svg` switches its `S`
 * on the OS scheme and the app theme is a `.dark` class. The ring and the tine
 * keep the brand colours in both themes.
 */
export function BrandMark({ className }: BrandMarkProps) {
  return (
    <svg
      viewBox="0 0 1026 1026"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
      className={cn('shrink-0', className)}
    >
      <circle cx="512.5" cy="512.4" r="459.4" fill="none" stroke="#1244CB" strokeWidth="105.6" />
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M501,218 L522,218 L547,225 L734,327 L752,349 L762,376 L763,461 L660,461 L658,404 L513,326 L395,390 L736,574 L753,595 L763,627 L760,658 L746,685 L724,704 L548,799 L529,806 L502,807 L475,798 L304,706 L290,696 L274,677 L266,660 L262,642 L263,564 L365,564 L368,622 L512,699 L630,635 L295,455 L276,436 L264,411 L264,368 L272,349 L288,329 L466,231 L485,222 L500,219 Z"
      />
      <path
        fill="#C1EC16"
        fillRule="evenodd"
        d="M749,746 L939,940 L1016,1020 L1016,1023 L879,1025 L874,1023 L816,964 L657,798 L660,793 L748,747 Z"
      />
    </svg>
  );
}
