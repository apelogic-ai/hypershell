import NextLink from "next/link";
import type { ComponentProps } from "react";

// Every link in the app: a page loads only its own data, so no link prefetches its destination unless it says so.
export default function Link({ prefetch = false, ...props }: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={prefetch} {...props} />;
}
