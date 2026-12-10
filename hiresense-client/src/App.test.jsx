import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

describe("resume file validation", () => {
  const MAX_BYTES = 5 * 1024 * 1024;

  test("displays the selected valid PDF name and formatted size", async () => {
    const user = userEvent.setup();
    render(<App />);
    const file = new File([new Uint8Array(2048)], "candidate-cv.pdf", {
      type: "application/pdf",
    });

    await user.upload(fileInput(), file);

    expect(screen.getByText("candidate-cv.pdf")).toBeInTheDocument();
    expect(screen.getByText("(2.0 KB)")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
  });

  test("accepts a PDF at the exact 5 MB limit", async () => {
    axios.post.mockResolvedValue({ data: { feedback: "ok" } });
    const user = userEvent.setup();
    render(<App />);
    const boundaryPdf = new File([new Uint8Array(MAX_BYTES)], "exact-5mb.pdf", {
      type: "application/pdf",
    });

    await fillForm(user, { file: boundaryPdf });

    expect(screen.getByText("exact-5mb.pdf")).toBeInTheDocument();
    expect(screen.getByText("(5.00 MB)")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await user.click(submitButton());
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  test("accepts an uppercase .PDF file when browser provides an empty MIME type", async () => {
    axios.post.mockResolvedValue({ data: { feedback: "ok" } });
    const user = userEvent.setup({ applyAccept: false });
    render(<App />);
    const emptyMimePdf = new File(["%PDF-1.4 resume"], "RESUME.PDF", {
      type: "",
    });

    await fillForm(user, { file: emptyMimePdf });

    expect(screen.getByText("RESUME.PDF")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await user.click(submitButton());
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  test("rejects a non-PDF file with an inline error and blocks submission", async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(<App />);
    const textFile = new File(["plain text resume"], "resume.txt", {
      type: "text/plain",
    });

    await fillForm(user, { file: textFile });

    expect(screen.getByRole("alert")).toHaveTextContent(/invalid file type/i);
    expect(fileInput()).toBeInvalid();
    expect(screen.queryByText("resume.txt")).not.toBeInTheDocument();
    expect(submitButton()).toBeDisabled();

    fireEvent.submit(submitButton().closest("form"));
    expect(axios.post).not.toHaveBeenCalled();
    expect(window.alert).not.toHaveBeenCalled();
  });

  test("rejects an executable renamed to .pdf based on MIME type", async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(<App />);
    const renamedExe = new File(["MZ..."], "resume.pdf", {
      type: "application/x-msdownload",
    });

    await fillForm(user, { file: renamedExe });

    expect(screen.getByRole("alert")).toHaveTextContent(/invalid file type/i);
    expect(screen.queryByText("resume.pdf")).not.toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
    expect(axios.post).not.toHaveBeenCalled();
  });

  test("rejects a non-.pdf extension even if MIME type is application/pdf", async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(<App />);
    const spoofedFile = new File(["%PDF-1.4"], "resume.exe", {
      type: "application/pdf",
    });

    await fillForm(user, { file: spoofedFile });

    expect(screen.getByRole("alert")).toHaveTextContent(/invalid file type/i);
    expect(screen.queryByText("resume.exe")).not.toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
    expect(axios.post).not.toHaveBeenCalled();
  });

  test("rejects a PDF larger than 5 MB with an inline error and blocks submission", async () => {
    const user = userEvent.setup();
    render(<App />);
    const oversizedPdf = new File([new Uint8Array(MAX_BYTES + 1)], "huge.pdf", {
      type: "application/pdf",
    });

    await fillForm(user, { file: oversizedPdf });

    expect(screen.getByRole("alert")).toHaveTextContent(/5 mb/i);
    expect(fileInput()).toBeInvalid();
    expect(screen.queryByText("huge.pdf")).not.toBeInTheDocument();
    expect(submitButton()).toBeDisabled();

    fireEvent.submit(submitButton().closest("form"));
    expect(axios.post).not.toHaveBeenCalled();
  });

  test("clears a previously selected valid file when an invalid file is chosen", async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(<App />);

    await fillForm(user, { file: resumeFile() });
    expect(screen.getByText("resume.pdf")).toBeInTheDocument();

    const invalidFile = new File(["hello"], "notes.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    await user.upload(fileInput(), invalidFile);

    expect(screen.queryByText("resume.pdf")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/invalid file type/i);
    expect(submitButton()).toBeDisabled();

    fireEvent.submit(submitButton().closest("form"));
    expect(axios.post).not.toHaveBeenCalled();
  });

  test("recovers and submits when a valid PDF is selected after an invalid file", async () => {
    axios.post.mockResolvedValue({ data: { feedback: "ok" } });
    const user = userEvent.setup({ applyAccept: false });
    render(<App />);

    const invalidFile = new File(["oops"], "bad.png", { type: "image/png" });
    await fillForm(user, { file: invalidFile });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();

    const validFile = resumeFile();
    await user.upload(fileInput(), validFile);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("resume.pdf")).toBeInTheDocument();
    expect(fileInput()).toBeValid();
    expect(submitButton()).toBeEnabled();

    await user.click(submitButton());
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axios.post.mock.calls[0][1].get("resume")).toBe(validFile);
  });

  test("clears validation error when the file selection is cleared", async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(<App />);

    const invalidFile = new File(["oops"], "bad.txt", { type: "text/plain" });
    await fillForm(user, { file: invalidFile });
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fireEvent.change(fileInput(), { target: { files: [] } });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(submitButton()).toBeEnabled();

    await user.click(submitButton());
    expect(window.alert).toHaveBeenCalledWith(
      "Please upload resume and enter job title"
    );
    expect(axios.post).not.toHaveBeenCalled();
  });
});
