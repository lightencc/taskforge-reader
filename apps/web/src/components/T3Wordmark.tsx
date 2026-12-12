import type { SVGProps } from "react";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M3.5 6.5L8.75 4.25L15.25 6.75L20.5 4.5V17.5L15.25 19.75L8.75 17.25L3.5 19.5V6.5Z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M8.75 4.25V17.25M15.25 6.75V19.75" stroke="currentColor" strokeWidth="1.75" />
    </svg>
  );
}
