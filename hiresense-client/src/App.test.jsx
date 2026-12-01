import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import App from "./App.jsx";

vi.mock("axios");

const resumeFile = () =>
  new File(["%PDF-1.4 fake resume"], "resume.pdf", { type: "application/pdf" });

const titleInput = () => screen.getByPlaceholderText("e.g. MERN Stack Developer");
const descInput = () => screen.getByPlaceholderText("Paste full job description here...");
const fileInput = () => document.querySelector('input[type="file"]');
const submitButton = () =>
  screen.getByRole("button", { name: /get ai suggestions|analyzing/i });

// Lets a test decide when the request to the server settles.
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const fillForm = async (user, { title = "React Developer", desc, file = resumeFile() } = {}) => {
  if (title) await user.type(titleInput(), title);
  if (desc) await user.type(descInput(), desc);
  if (file) await user.upload(fileInput(), file);
};

beforeEach(() => {
  vi.spyOn(window, "alert").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("form", () => {
  test("shows the form and no feedback at first", () => {
    render(<App />);

    expect(screen.getByRole("heading", { name: "HireSense" })).toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
    expect(screen.queryByText(/smart resume feedback/i)).not.toBeInTheDocument();
  });

  test("does not submit without a job title", async () => {
    const user = userEvent.setup();
    render(<App />);
    await fillForm(user, { title: "" });

    await user.click(submitButton());

    expect(titleInput()).toBeInvalid();
    expect(axios.post).not.toHaveBeenCalled();
  });

  test("does not submit without a resume and tells the user why", async () => {
    const user = userEvent.setup();
    render(<App />);
    await fillForm(user, { file: null });

    await user.click(submitButton());

    expect(window.alert).toHaveBeenCalledWith(
      "Please upload resume and enter job title"
    );
    expect(axios.post).not.toHaveBeenCalled();
  });

  test("shows the name of the selected resume", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.upload(fileInput(), resumeFile());

    expect(screen.getByText("resume.pdf")).toBeInTheDocument();
  });

  test("sends the resume, title and description to the analyze endpoint", async () => {
    axios.post.mockResolvedValue({ data: { feedback: "ok" } });
    const user = userEvent.setup();
    render(<App />);
    const file = resumeFile();
    await fillForm(user, { desc: "Build React apps", file });

    await user.click(submitButton());

    expect(axios.post).toHaveBeenCalledTimes(1);
    const [url, body] = axios.post.mock.calls[0];
    expect(url).toBe("http://localhost:5000/api/analyze");
    expect(body).toBeInstanceOf(FormData);
    expect(body.get("resume")).toBe(file);
    expect(body.get("jobTitle")).toBe("React Developer");
    expect(body.get("jobDesc")).toBe("Build React apps");
  });
});

describe("analysis", () => {
  test("disables the button while the analysis is running", async () => {
    const request = deferred();
    axios.post.mockReturnValue(request.promise);
    const user = userEvent.setup();
    render(<App />);
    await fillForm(user);

    await user.click(submitButton());

    expect(submitButton()).toBeDisabled();
    expect(submitButton()).toHaveTextContent("Analyzing...");

    request.resolve({ data: { feedback: "done" } });

    await waitFor(() => expect(submitButton()).toBeEnabled());
    expect(submitButton()).toHaveTextContent("Get AI Suggestions");
  });

  test("renders the feedback from a successful response as Markdown", async () => {
    axios.post.mockResolvedValue({
      data: { feedback: "## Executive Summary\n\n- Strong React background" },
    });
    const user = userEvent.setup();
    render(<App />);
    await fillForm(user);

    await user.click(submitButton());

    expect(await screen.findByText(/smart resume feedback/i)).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Executive Summary" })
    ).toBeInTheDocument();
    expect(screen.getByRole("listitem")).toHaveTextContent("Strong React background");
  });

  test("alerts the user and re-enables the button when the request fails", async () => {
    axios.post.mockRejectedValue(new Error("Network Error"));
    const user = userEvent.setup();
    render(<App />);
    await fillForm(user);

    await user.click(submitButton());

    await waitFor(() =>
      expect(window.alert).toHaveBeenCalledWith("Something went wrong.")
    );
    expect(submitButton()).toBeEnabled();
    expect(screen.queryByText(/smart resume feedback/i)).not.toBeInTheDocument();
  });
});

describe("copy feedback", () => {
  const showFeedback = async (user) => {
    axios.post.mockResolvedValue({ data: { feedback: "## Feedback\n\n- Point" } });
    render(<App />);
    await fillForm(user);
    await user.click(submitButton());
    return screen.findByRole("button", { name: /copy feedback/i });
  };

  test("copies the raw Markdown and confirms it", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const copyButton = await showFeedback(user);

    await user.click(copyButton);

    expect(writeText).toHaveBeenCalledWith("## Feedback\n\n- Point");
    expect(await screen.findByRole("button", { name: /copied!/i })).toBeInTheDocument();
  });

  test("shows an error when the clipboard rejects the copy", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    const copyButton = await showFeedback(user);

    await user.click(copyButton);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /failed to copy feedback/i
    );
  });
});
