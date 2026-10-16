import { test, expect } from "@playwright/test";
test("only reviewed account categories feed separate portfolio and cash models", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Connections", exact: true })
    .click();
  await page
    .getByRole("checkbox", { name: /Preview fictional account data/ })
    .check();
  await page.getByRole("button", { name: "Load fictional accounts" }).click();
  await page
    .getByRole("combobox", {
      name: "Classification for Fictional emergency savings",
      exact: true,
    })
    .selectOption("investment");
  await expect(
    page.getByText("Reviewed emergency cash", { exact: true }).locator(".."),
  ).toContainText("$0");
  await expect(
    page
      .getByText("Reviewed eligible investments", { exact: true })
      .locator(".."),
  ).toContainText("$446,667");
  await page
    .getByRole("checkbox", { name: /I reviewed included balances/ })
    .check();
  await page
    .getByRole("button", { name: "Apply reviewed fictional balances" })
    .click();
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Your Freedom", exact: true })
    .click();
  await expect(page.getByTestId("funded-months")).toHaveText("2.1");
  await expect(page.getByTestId("runway")).toContainText("0.0");
  await page.getByRole("button", { name: "Reset demo" }).click();
  await expect(page.getByTestId("funded-months")).toHaveText("2.0");
  await expect(page.getByTestId("runway")).toContainText("6.0");
});
