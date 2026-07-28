import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { launchIsolatedPackagedApp } from "./isolated-packaged-app";

const executablePath = join(
  process.cwd(),
  "out",
  "静态漫工作台-darwin-arm64",
  "静态漫工作台.app",
  "Contents",
  "MacOS",
  "静态漫工作台"
);

test("the create Project dialog contains long paths and every action at the minimum window size", async () => {
  const longDirectoryPath = join(
    "/Users/qa/制作项目",
    ...Array.from({ length: 12 }, (_, index) => `第${index + 1}层超长目录名称`)
  );
  const { electronApplication, close } =
    await launchIsolatedPackagedApp(executablePath);

  try {
    await electronApplication.evaluate(({ dialog }, selectedPath) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [selectedPath]
      });
    }, longDirectoryPath);

    const page = await electronApplication.firstWindow();
    await expect
      .poll(() => page.evaluate(() => [innerWidth, innerHeight]))
      .toEqual([1180, 720]);

    await page.getByRole("button", { name: "新建项目" }).click();
    await page.getByLabel("项目名称").fill("长路径布局验收");
    await page.getByRole("button", { name: "选择位置" }).click();
    await page.getByRole("radio", { name: "横屏 16:9" }).check();

    const dialog = page.getByRole("dialog", { name: "新建项目" });
    const dialogBox = await dialog.boundingBox();
    expect(dialogBox).not.toBeNull();

    const overflow = await dialog.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);

    const chooseLocation = dialog.getByRole("button", {
      name: "选择位置"
    });
    const chooseLocationLayout = await chooseLocation.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        borderBoxWidth: element.getBoundingClientRect().width,
        clientWidth: element.clientWidth,
        flexShrink: style.flexShrink,
        scrollWidth: element.scrollWidth,
        whiteSpace: style.whiteSpace
      };
    });
    expect(chooseLocationLayout.flexShrink).toBe("0");
    expect(chooseLocationLayout.whiteSpace).toBe("nowrap");
    expect(chooseLocationLayout.borderBoxWidth).toBeGreaterThanOrEqual(80);
    expect(chooseLocationLayout.scrollWidth).toBeLessThanOrEqual(
      chooseLocationLayout.clientWidth
    );

    const locationOutput = dialog.locator(".location-row output");
    const [outputBox, chooseLocationBox] = await Promise.all([
      locationOutput.boundingBox(),
      chooseLocation.boundingBox()
    ]);
    expect(outputBox).not.toBeNull();
    expect(chooseLocationBox).not.toBeNull();
    expect(outputBox!.x + outputBox!.width).toBeLessThanOrEqual(
      chooseLocationBox!.x
    );

    for (const name of ["选择位置", "取消", "创建"]) {
      const buttonBox = await dialog.getByRole("button", { name }).boundingBox();
      expect(buttonBox, `${name} should be visible`).not.toBeNull();
      expect(buttonBox!.x).toBeGreaterThanOrEqual(dialogBox!.x);
      expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(
        dialogBox!.x + dialogBox!.width
      );
    }
  } finally {
    await close();
  }
});
