import { describe, it, expect } from "vitest";
import { extractClassName, splitTestName } from "./test-diff.js";

describe("splitTestName", () => {
  const cases: Array<[name: string, className: string, methodName: string]> = [
    // Java, .NET
    ["com.example.SomeClass.testMethod", "SomeClass", "testMethod"],
    ["SomeClass.testMethod", "SomeClass", "testMethod"],
    ["testMethod", "testMethod", "testMethod"],
    ["com.example.Outer$Inner.testMethod", "Outer$Inner", "testMethod"],
    ["com.example.SomeClass.testMethod(1.5, a.b)", "SomeClass", "testMethod(1.5, a.b)"],
    ["Suite: com.example.SomeClass.testMethod", "SomeClass", "testMethod"],
    ["My Suite: com.example.SomeClass.testMethod(1.5)", "SomeClass", "testMethod(1.5)"],
    ["com.example.CartTest.total is 9.99", "CartTest", "total is 9.99"],
    ["Regression (Chrome): com.shop.CartTest.testAdd", "CartTest", "testAdd"],
    ["Smoke [UAT]: com.shop.CartTest.testAdd(1)", "CartTest", "testAdd(1)"],
    ['Shop.Tests.CartTests("chrome").AddItem', 'CartTests("chrome")', "AddItem"],
    ['Shop.Tests.CartTests("a.b").AddItem(1.5)', 'CartTests("a.b")', "AddItem(1.5)"],
    ["com.shop.CartSpec.returns error: not found", "CartSpec", "returns error: not found"],
    ["com.shop.CartSpec.cart > checkout works", "CartSpec", "cart > checkout works"],
    ["com.shop.CartTest.перевірка суми кошика", "CartTest", "перевірка суми кошика"],
    ["com.shop.КошикТест.сума", "КошикТест", "сума"],
    ["com.shop.CartTest.500 error is shown", "CartTest", "500 error is shown"],
    ["com.shop.CartTest.user's cart is empty", "CartTest", "user's cart is empty"],
    ["com.shop.CartTest.adds, then removes", "CartTest", "adds, then removes"],
    ["com.shop.CartTest.add-item works", "CartTest", "add-item works"],
    ["Suite: com.shop.CartTest.user's cart is empty", "CartTest", "user's cart is empty"],
    ["works, e.g. with v1.5 and up", "works, e.g. with v1.5 and up", "works, e.g. with v1.5 and up"],
    ["v1.5 works", "v1.5 works", "v1.5 works"],
    // Python
    ["tests.test_cart.test_add[1.5-x]", "test_cart", "test_add[1.5-x]"],
    ["tests/test_cart.py::test_add", "tests/test_cart.py", "test_add"],
    // JavaScript
    ["cart.test.js: Shopping cart: adds total of 9.99 USD", "cart.test.js: Shopping cart", "adds total of 9.99 USD"],
    ["cart.spec.ts › Checkout › pays 9.99", "cart.spec.ts › Checkout", "pays 9.99"],
    ["cart.spec.ts > pays", "cart.spec.ts", "pays"],
    ["Shopping Cart.adds item", "Shopping Cart", "adds item"],
    ["adds total of 9.99 USD", "adds total of 9.99 USD", "adds total of 9.99 USD"],
    ["cart.test.js: Cart (mobile): window.open works", "cart.test.js: Cart (mobile)", "window.open works"],
    // Go, Rust, PHP, C++
    ["github.com/org/shop/cart.TestAdd/zero", "cart", "TestAdd/zero"],
    ["shop/cart.TestAdd", "cart", "TestAdd"],
    ["cart::tests::adds", "cart::tests", "adds"],
    ["App\\Tests\\CartTest::testAdd", "CartTest", "testAdd"],
    ["CartTest.Adds", "CartTest", "Adds"],
  ];

  it("extractClassName returns the class", () => expect(extractClassName("com.example.A.b")).toBe("A"));

  for (const [name, className, methodName] of cases) {
    it(name, () => expect(splitTestName(name)).toEqual({ className, methodName }));
  }
});
