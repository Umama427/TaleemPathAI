export function BrandMark({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <div
      className={`${className} rounded-xl bg-gradient-to-br from-[#0F3D6E] via-[#174EA6] to-[#0EA5E9] flex items-center justify-center shadow-[0_6px_16px_-6px_rgba(23,78,166,0.55)] shrink-0`}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className="w-[58%] h-[58%] text-white"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 3L2 8.5L12 14L22 8.5L12 3Z" />
        <path d="M6 11V16.5C6 18.2 8.7 20 12 20C15.3 20 18 18.2 18 16.5V11" />
        <path d="M22 8.5V14.5" />
      </svg>
    </div>
  );
}
