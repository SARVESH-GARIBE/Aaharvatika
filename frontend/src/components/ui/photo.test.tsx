import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Photo } from "./Photo";

describe("Photo", () => {
  it("is decorative: hidden from screen readers, empty alt, lazy by default, fixed aspect", () => {
    const { container } = render(<Photo src="/images/food/dal.webp" aspect="aspect-[5/2]" />);
    const box = container.firstElementChild as HTMLElement;
    expect(box.getAttribute("aria-hidden")).toBe("true");
    expect(box.className).toContain("aspect-[5/2]");
    const img = container.querySelector("img") as HTMLImageElement;
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("loading")).toBe("lazy");
  });

  it("shows the placeholder until loaded, then the photo", () => {
    const { container } = render(<Photo src="/images/food/dal.webp" />);
    const img = container.querySelector("img") as HTMLImageElement;
    expect(img.className).toContain("opacity-0");
    fireEvent.load(img);
    expect(img.className).toContain("opacity-100");
  });

  it("falls back to the placeholder when the image fails, or when there is none", () => {
    const { container, rerender } = render(<Photo src="/images/missing.webp" />);
    fireEvent.error(container.querySelector("img") as HTMLImageElement);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
    rerender(<Photo src={null} />);
    expect(container.querySelector("img")).toBeNull();
  });
});
