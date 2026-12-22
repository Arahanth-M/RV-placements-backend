/**
 * Add 50 MCQs to Devomation AI's OA tab (role: AI Engineer).
 * Writes only Devomation AI's company_platform_content; appends to mcqQuestions.
 *
 * Usage:
 *   node scripts/addDevomationAiAiEngineerMcqs.js
 *   node scripts/addDevomationAiAiEngineerMcqs.js --write
 */
import crypto from "crypto";
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const WRITE = process.argv.includes("--write");
const COMPANY_NAME = "Devomation AI";
const ROLE_KEY = "ai-engineer";

/** [question, [A, B, C, D], correct letter, explanation] */
const MCQS = [
  [
    "Which Python library is primarily used for numerical computations and working with multidimensional arrays?",
    ["Flask", "NumPy", "BeautifulSoup", "Django"],
    "B",
    "NumPy provides efficient numerical operations and multidimensional array handling in Python. It is widely used in machine learning and scientific computing.",
  ],
  [
    "What is the output of the following Python code?\n\nx = [1, 2, 3, 4]\nprint(x[-2])",
    ["1", "2", "3", "4"],
    "C",
    "Negative indexing starts from the end of a list. The index -1 represents 4, while -2 represents 3.",
  ],
  [
    "Which Pandas function is used to identify missing values in a DataFrame?",
    ["df.remove()", "df.isnull()", "df.empty()", "df.delete()"],
    "B",
    "The isnull() function identifies missing or null values and returns Boolean results for each element.",
  ],
  [
    "What is the primary purpose of feature scaling in machine learning?",
    [
      "To increase the number of features",
      "To normalize feature ranges",
      "To remove all missing values",
      "To increase dataset size",
    ],
    "B",
    "Feature scaling brings numerical features to comparable ranges. It is particularly important for algorithms such as KNN, SVM and gradient-based models.",
  ],
  [
    "Which function is commonly used to split a dataset into training and testing sets in Scikit-learn?",
    ["train_test_split()", "split_dataset()", "dataset.divide()", "sklearn.partition()"],
    "A",
    "Scikit-learn's train_test_split() divides a dataset into separate training and testing subsets to evaluate model performance.",
  ],
  [
    "Which of the following is an example of supervised learning?",
    ["K-Means Clustering", "Principal Component Analysis", "Linear Regression", "Apriori Algorithm"],
    "C",
    "Linear Regression learns relationships between input features and labelled target values. It is a supervised learning algorithm.",
  ],
  [
    "What is overfitting in machine learning?",
    [
      "The model performs poorly on both training and testing data",
      "The model performs well on training data but poorly on unseen data",
      "The model cannot learn any patterns",
      "The model has too few parameters",
    ],
    "B",
    "Overfitting occurs when a model memorizes training patterns instead of learning generalizable relationships.",
  ],
  [
    "Which algorithm is commonly used for classification problems?",
    ["Linear Regression", "Logistic Regression", "K-Means", "PCA"],
    "B",
    "Logistic Regression predicts class probabilities and is commonly used for binary and multiclass classification.",
  ],
  [
    "What is the purpose of a confusion matrix?",
    [
      "To visualize model architecture",
      "To measure training time",
      "To evaluate classification performance",
      "To reduce dataset dimensions",
    ],
    "C",
    "A confusion matrix compares actual and predicted classes using true positives, true negatives, false positives and false negatives.",
  ],
  [
    "Which evaluation metric is most suitable when false negatives are particularly costly?",
    ["Precision", "Recall", "Accuracy", "Mean Squared Error"],
    "B",
    "Recall measures the proportion of actual positive cases correctly identified. High recall helps minimize false negatives.",
  ],
  [
    "What does the learning rate control during model training?",
    [
      "Number of training samples",
      "Size of parameter updates",
      "Number of features",
      "Number of output classes",
    ],
    "B",
    "Learning rate determines how large the optimization steps are when updating model parameters during training.",
  ],
  [
    "Which technique is commonly used to reduce overfitting?",
    [
      "Increasing model complexity",
      "Removing the testing dataset",
      "Regularization",
      "Training on the same data repeatedly without validation",
    ],
    "C",
    "Regularization penalizes overly complex models and helps improve generalization to unseen data.",
  ],
  [
    "What is the primary purpose of an activation function in a neural network?",
    [
      "To store training data",
      "To introduce non-linearity",
      "To reduce dataset size",
      "To calculate accuracy",
    ],
    "B",
    "Activation functions allow neural networks to learn complex nonlinear relationships rather than behaving like simple linear models.",
  ],
  [
    "Which activation function is commonly used in hidden layers of deep neural networks?",
    ["ReLU", "Softmax", "Linear only", "Sigmoid only"],
    "A",
    "ReLU outputs zero for negative inputs and the input itself for positive values. It is widely used in hidden layers because it is computationally simple.",
  ],
  [
    "What is backpropagation used for?",
    [
      "Data collection",
      "Updating model weights using gradients",
      "Removing duplicate records",
      "Splitting training data",
    ],
    "B",
    "Backpropagation calculates gradients of the loss with respect to model parameters. An optimizer uses these gradients to update the weights.",
  ],
  [
    "Which neural network architecture is particularly suitable for image recognition tasks?",
    ["CNN", "RNN", "Decision Tree", "Linear Regression"],
    "A",
    "Convolutional Neural Networks extract spatial patterns and features from images using convolution operations.",
  ],
  [
    "What is the purpose of an epoch in neural network training?",
    [
      "One complete pass through the training dataset",
      "One prediction",
      "One gradient calculation",
      "One testing sample",
    ],
    "A",
    "An epoch represents one complete iteration over all training samples. Training typically requires multiple epochs.",
  ],
  [
    "What does tokenization mean in Natural Language Processing?",
    [
      "Converting text into smaller units such as words or subwords",
      "Converting text into images",
      "Removing all punctuation permanently",
      "Translating text into another language",
    ],
    "A",
    "Tokenization breaks text into smaller units called tokens. These tokens are converted into numerical IDs before being processed by language models.",
  ],
  [
    "What is the primary purpose of word embeddings?",
    [
      "To compress images",
      "To represent words as numerical vectors",
      "To remove stopwords",
      "To translate code",
    ],
    "B",
    "Embeddings represent words or tokens as dense numerical vectors that capture semantic and contextual relationships.",
  ],
  [
    "Which architecture is the foundation of modern models such as BERT and GPT?",
    ["Decision Trees", "Transformer", "K-Means", "Naive Bayes"],
    "B",
    "Transformers use attention mechanisms to process relationships between tokens and form the foundation of most modern LLMs.",
  ],
  [
    "What is the primary purpose of the attention mechanism in Transformers?",
    [
      "To increase dataset size",
      "To help the model focus on relevant tokens",
      "To remove all repeated words",
      "To reduce the number of training samples",
    ],
    "B",
    "Attention allows a model to calculate the importance of different tokens when processing a particular token, helping it understand contextual relationships.",
  ],
  [
    "What is the main difference between BERT and GPT in their original architectures?",
    [
      "BERT uses bidirectional context, while GPT uses causal/autoregressive context",
      "BERT is only used for images",
      "GPT cannot generate text",
      "Both use exactly the same training objective",
    ],
    "A",
    "BERT considers context from both directions, whereas GPT predicts the next token using previously available tokens.",
  ],
  [
    "What is a Large Language Model (LLM)?",
    [
      "A database management system",
      "A neural network trained on large amounts of data to process and generate language",
      "A programming language",
      "An image compression algorithm",
    ],
    "B",
    "LLMs learn statistical patterns and representations from large text datasets. They can perform tasks such as text generation, summarization, question answering and coding.",
  ],
  [
    "How does a typical autoregressive LLM generate a response?",
    [
      "It generates the entire response in one operation",
      "It predicts one token at a time based on previous context",
      "It retrieves a complete answer from a fixed database every time",
      "It randomly selects words from its training dataset",
    ],
    "B",
    "An autoregressive LLM predicts a probability distribution over the next token, selects a token and repeats the process until generation stops.",
  ],
  [
    "What happens when text is passed into an LLM before processing?",
    [
      "It is directly converted into images",
      "It is tokenized and converted into token IDs and embeddings",
      "It is stored permanently in the model",
      "It is converted into SQL queries",
    ],
    "B",
    "The tokenizer converts text into token IDs, which are mapped to embedding vectors and combined with positional information before entering the Transformer layers.",
  ],
  [
    "What are Query, Key and Value (Q, K, V) in Transformer attention?",
    [
      "Three different datasets",
      "Components used to calculate attention relationships and combine information",
      "Three types of neural networks",
      "Three optimization algorithms",
    ],
    "B",
    "Queries and keys determine attention scores, while values provide the information combined using those scores. This allows the model to selectively use contextual information.",
  ],
  [
    "What is the role of positional encoding or positional information in Transformers?",
    [
      "To store user passwords",
      "To provide information about token positions and order",
      "To increase the training dataset",
      "To remove repeated tokens",
    ],
    "B",
    "Self-attention alone does not inherently encode token order. Positional information helps the model distinguish between different token positions.",
  ],
  [
    "What does the softmax function do in the final output layer of a typical next-token prediction model?",
    [
      "Converts logits into a probability distribution",
      "Removes model parameters",
      "Calculates training time",
      "Converts tokens into images",
    ],
    "A",
    "Softmax transforms output logits into probabilities across the vocabulary, representing the model's predicted likelihood for each possible next token.",
  ],
  [
    "What is the primary objective of pretraining an LLM?",
    [
      "To learn general language patterns and representations from large datasets",
      "To connect the model to the internet",
      "To create a frontend application",
      "To store user conversations permanently",
    ],
    "A",
    "Pretraining teaches the model language structure, patterns and general knowledge by optimizing a training objective over large amounts of data.",
  ],
  [
    "What is the purpose of the loss function during LLM training?",
    [
      "To measure the difference between model predictions and target outputs",
      "To increase the number of tokens",
      "To store model checkpoints",
      "To convert text into embeddings",
    ],
    "A",
    "The loss function quantifies prediction errors, such as next-token prediction errors. Training attempts to minimize this loss through optimization.",
  ],
  [
    "What is the difference between pretraining and fine-tuning?",
    [
      "Both are exactly the same process",
      "Pretraining develops general capabilities, while fine-tuning further adapts a pretrained model to a specific task or behavior",
      "Fine-tuning always requires training from scratch",
      "Pretraining only changes the frontend",
    ],
    "B",
    "Pretraining learns broad patterns from large datasets, while fine-tuning updates a pretrained model using a more specific dataset to improve performance on targeted tasks.",
  ],
  [
    "What is Supervised Fine-Tuning (SFT)?",
    [
      "Training a model using labelled input-output examples",
      "Training a model without any data",
      "Compressing an existing model",
      "Increasing the model's context window",
    ],
    "A",
    "SFT uses curated examples, such as user instructions paired with desired assistant responses, to teach a model how to respond appropriately.",
  ],
  [
    "What is LoRA (Low-Rank Adaptation) used for?",
    [
      "Training a completely new LLM from scratch",
      "Fine-tuning models efficiently by training small low-rank adapter matrices",
      "Increasing internet bandwidth",
      "Converting text into audio",
    ],
    "B",
    "LoRA freezes most original model weights and trains a relatively small number of additional parameters, reducing memory and computational requirements.",
  ],
  [
    "What is Quantization in LLMs?",
    [
      "Increasing the number of model parameters",
      "Representing model weights using lower numerical precision",
      "Converting text into images",
      "Increasing training dataset size",
    ],
    "B",
    "Quantization reduces the precision used to represent model weights, such as converting FP16 weights to INT8 or INT4, potentially reducing memory usage and inference costs.",
  ],
  [
    "What is catastrophic forgetting in fine-tuning?",
    [
      "When a model loses previously learned capabilities while adapting to new data",
      "When a model increases its vocabulary",
      "When a model generates longer responses",
      "When a model is connected to a vector database",
    ],
    "A",
    "Catastrophic forgetting occurs when training on new tasks or datasets negatively affects previously acquired knowledge or capabilities.",
  ],
  [
    "What is Reinforcement Learning from Human Feedback (RLHF)?",
    [
      "Training a model exclusively using random text",
      "Using human preference feedback to improve model behavior through a reinforcement learning process",
      "Converting a model into a database",
      "Increasing the model's vocabulary size",
    ],
    "B",
    "RLHF uses human preference data, often through a reward model, to optimize model responses. It is one approach used for aligning language models with human preferences.",
  ],
  [
    "Why is a validation dataset used during model training?",
    [
      "To evaluate model performance during training and help tune hyperparameters",
      "To replace the training dataset",
      "To permanently store model weights",
      "To generate random tokens",
    ],
    "A",
    "Validation data helps assess generalization during development and supports model selection and hyperparameter tuning without using the final test set.",
  ],
  [
    "What is the purpose of gradient clipping during neural network training?",
    [
      "To increase the number of model layers",
      "To limit excessively large gradients and improve training stability",
      "To remove training data",
      "To increase token vocabulary",
    ],
    "B",
    "Gradient clipping limits gradient magnitudes, helping prevent unstable parameter updates caused by exploding gradients.",
  ],
  [
    "What is the difference between full fine-tuning and parameter-efficient fine-tuning (PEFT)?",
    [
      "Full fine-tuning updates all or most model parameters, while PEFT updates a small subset or additional parameters",
      "PEFT always requires more memory",
      "Full fine-tuning does not use training data",
      "Both are identical",
    ],
    "A",
    "PEFT methods such as LoRA reduce the number of trainable parameters, making adaptation more resource-efficient than updating the entire model.",
  ],
  [
    "What is the main purpose of a learning rate scheduler during LLM training?",
    [
      "To adjust the learning rate during training",
      "To increase the number of training examples",
      "To create token embeddings",
      "To remove attention layers",
    ],
    "A",
    "Learning rate schedulers modify the learning rate over time, often using warmup and decay strategies to improve training stability and convergence.",
  ],
  [
    "What is prompt engineering?",
    [
      "Designing effective inputs to guide an AI model's output",
      "Training a model from scratch",
      "Building a database",
      "Increasing GPU memory",
    ],
    "A",
    "Prompt engineering involves structuring instructions, context and examples to improve the quality and relevance of model responses.",
  ],
  [
    "What does temperature control in an LLM?",
    [
      "Physical temperature of the GPU",
      "Randomness of generated responses",
      "Model training duration",
      "Number of model parameters",
    ],
    "B",
    "Higher temperature generally produces more varied outputs, while lower temperature makes generation more predictable by changing the sampling distribution.",
  ],
  [
    "What is hallucination in Generative AI?",
    [
      "When a model generates incorrect or fabricated information confidently",
      "When a model stops responding",
      "When a model generates only code",
      "When a model uses too much memory",
    ],
    "A",
    "Hallucination occurs when an AI model generates plausible-sounding but factually incorrect or unsupported information.",
  ],
  [
    "What is the primary purpose of RAG (Retrieval-Augmented Generation)?",
    [
      "To train a new LLM from scratch",
      "To retrieve relevant external information and provide it as context to an LLM",
      "To increase GPU processing speed",
      "To replace tokenization",
    ],
    "B",
    "RAG retrieves relevant information from external sources and supplies it to the LLM to generate more grounded and contextually relevant answers.",
  ],
  [
    "What is the primary purpose of a vector database in a RAG application?",
    [
      "To store videos",
      "To perform similarity searches over vector embeddings",
      "To execute Python programs",
      "To manage user authentication",
    ],
    "B",
    "Vector databases store embeddings and retrieve semantically similar content using vector similarity search.",
  ],
  [
    "Why are documents split into smaller chunks in a RAG pipeline?",
    [
      "To reduce the relevance of information",
      "To make retrieval more targeted and manageable",
      "To remove the need for embeddings",
      "To increase hallucinations",
    ],
    "B",
    "Chunking divides large documents into smaller sections, allowing the retrieval system to identify relevant passages rather than supplying entire documents.",
  ],
  [
    "What is the primary purpose of an embedding model in a RAG system?",
    [
      "To convert text into numerical vector representations",
      "To generate passwords",
      "To execute SQL queries",
      "To train an LLM from scratch",
    ],
    "A",
    "Embedding models convert text into vectors that capture semantic information, allowing similar queries and document passages to be matched.",
  ],
  [
    "What is the purpose of reranking in a RAG pipeline?",
    [
      "To retrain the LLM",
      "To reorder retrieved documents based on their relevance to the query",
      "To convert documents into images",
      "To remove the embedding model",
    ],
    "B",
    "A reranker evaluates retrieved candidates more precisely and places the most relevant passages first before passing them to the LLM.",
  ],
  [
    "You are building an AI chatbot that answers questions using a company's internal PDF documents. Which approach is most appropriate?",
    [
      "Train a new LLM from scratch for every PDF",
      "Use RAG with document extraction, chunking, embeddings, retrieval and LLM generation",
      "Store all PDFs as images and ask the LLM to guess the answers",
      "Use only a frontend application without a backend",
    ],
    "B",
    "RAG allows the chatbot to retrieve relevant information from company documents and use it as context when generating responses, without retraining the base LLM for every document.",
  ],
  [
    "What is the difference between RAG and fine-tuning?",
    [
      "Both are exactly the same",
      "RAG provides external information as context during inference, while fine-tuning updates model parameters through additional training",
      "Fine-tuning only works with images",
      "RAG always requires training a new LLM",
    ],
    "B",
    "RAG is useful when a model needs access to changing or private external knowledge, whereas fine-tuning is useful for adapting model behavior, style or task-specific capabilities.",
  ],
];

function mcqItem([question, options, answer, explanation], now) {
  const letters = ["A", "B", "C", "D"];
  if (options.length !== 4) throw new Error(`Expected 4 options: ${question}`);
  if (!letters.includes(answer)) throw new Error(`Bad answer ${answer}: ${question}`);
  return {
    prepRoleKey: ROLE_KEY,
    question,
    optionA: options[0],
    optionB: options[1],
    optionC: options[2],
    optionD: options[3],
    answer,
    intuition: explanation,
    mcqMetadata: {
      options: options.map((text, i) => ({ id: letters[i], text })),
      correctOptionId: answer,
      explanation,
    },
    status: "approved",
    isAnonymous: false,
    approvedAt: now,
  };
}

function fingerprint(rows) {
  return crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

async function snapshot(col, keepId) {
  const others = await col.find({ companyId: { $ne: keepId } }).sort({ _id: 1 }).toArray();
  const own = await col.findOne({ companyId: keepId });
  const { mcqQuestions = [], updatedAt, ...ownRest } = own;
  return {
    othersCount: others.length,
    others: fingerprint(others),
    ownOtherFields: fingerprint(ownRest),
    ownExistingMcqs: fingerprint(mcqQuestions.filter((q) => q?.prepRoleKey !== ROLE_KEY)),
  };
}

async function main() {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set");
  if (MCQS.length !== 50) throw new Error(`Expected 50 MCQs, found ${MCQS.length}`);
  await mongoose.connect(process.env.MONGO_URI, {
    dbName: process.env.MONGODB_DB_NAME,
    serverSelectionTimeoutMS: 20000,
  });
  const db = mongoose.connection.db;
  const col = db.collection("company_platform_content");

  const rows = await db
    .collection("companies")
    .find({ name: COMPANY_NAME })
    .project({ name: 1, business_model: 1 })
    .toArray();
  if (rows.length !== 1) throw new Error(`Expected one ${COMPANY_NAME}, found ${rows.length}`);
  const company = rows[0];
  console.log(`${COMPANY_NAME} business_model=${JSON.stringify(company.business_model)}`);

  const doc = await col.findOne({ companyId: company._id });
  if (!doc) throw new Error(`${COMPANY_NAME} has no platform content document`);
  if (!(doc.prepRoles || []).some((role) => role?.key === ROLE_KEY)) {
    throw new Error(`${COMPANY_NAME} has no prep role ${ROLE_KEY}`);
  }

  const now = new Date();
  const items = MCQS.map((row) => mcqItem(row, now));
  const questions = new Set(items.map((item) => item.question));
  if (questions.size !== items.length) throw new Error("Duplicate questions in the input");
  const existing = new Set((doc.mcqQuestions || []).map((q) => String(q?.question || "").trim()));
  const dupes = items.filter((item) => existing.has(item.question.trim()));
  if (dupes.length) throw new Error(`${dupes.length} MCQ(s) already present; refusing to add twice`);

  const counts = { A: 0, B: 0, C: 0, D: 0 };
  items.forEach((item) => (counts[item.answer] += 1));
  console.log(`${items.length} MCQs ready, answers ${JSON.stringify(counts)}`);
  console.log(`existing MCQs: ${(doc.mcqQuestions || []).length}`);

  if (!WRITE) {
    console.log("Dry run only. Re-run with --write.");
    await mongoose.disconnect();
    return;
  }

  const before = await snapshot(col, company._id);
  const result = await col.updateOne(
    { _id: doc._id, companyId: company._id },
    { $push: { mcqQuestions: { $each: items } }, $set: { updatedAt: now } }
  );
  if (result.matchedCount !== 1 || result.modifiedCount !== 1) {
    throw new Error(`Update failed for ${COMPANY_NAME}`);
  }
  const after = await snapshot(col, company._id);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error(`Other data changed: ${JSON.stringify({ before, after })}`);
  }

  const saved = await col.findOne({ _id: doc._id }, { projection: { mcqQuestions: 1 } });
  const byRole = {};
  for (const q of saved.mcqQuestions || []) byRole[q?.prepRoleKey] = (byRole[q?.prepRoleKey] || 0) + 1;
  console.log(`${COMPANY_NAME} MCQs by role: ${JSON.stringify(byRole)}`);
  console.log(`Other companies unchanged: ${before.othersCount} docs`);
  console.log("Devomation AI's other fields and existing MCQs unchanged");
  await mongoose.disconnect();
}

main()
  .then(() => process.exit(0))
  .catch(async (error) => {
    console.error(error);
    try {
      await mongoose.disconnect();
    } catch {
      // ignore
    }
    process.exit(1);
  });
