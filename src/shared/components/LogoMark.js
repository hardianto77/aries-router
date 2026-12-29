"use client";

import React from "react";

export default function LogoMark({ className = "size-full" }) {
  return (
    <span className={`relative inline-flex items-center justify-center overflow-hidden rounded-[22%] ${className}`.trim()}>
      <img
        src="/logo.png"
        alt="Aries Router"
        width={64}
        height={64}
        className="size-full object-contain block select-none"
        draggable="false"
      />
    </span>
  );
}
