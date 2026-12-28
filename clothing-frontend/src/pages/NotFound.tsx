import { Link } from "react-router-dom";

export default function NotFound() {
  return (
    <div className="min-h-[60vh] flex flex-col items-center justify-center gap-6 px-6 text-center">
      <p className="font-sans text-[10px] tracking-widest uppercase text-textMuted dark:text-textMuted-dark">
        404
      </p>
      <h1 className="font-heading font-light text-4xl text-textPrimary dark:text-textPrimary-dark">
        This page doesn't exist.
      </h1>
      <Link
        to="/"
        className="font-sans text-[11px] tracking-widest uppercase border-b pb-1 text-textPrimary dark:text-textPrimary-dark border-textPrimary dark:border-textPrimary-dark"
      >
        Back to the homepage
      </Link>
    </div>
  );
}
